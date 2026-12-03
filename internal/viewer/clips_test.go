//go:build linux || darwin

package viewer

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"io"
	"maps"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/goliatone/go-cam-stream/config"
	"github.com/goliatone/go-cam-stream/data/api"
	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
	"github.com/goliatone/go-cam-stream/pkg/camstream/strategies/rtsp"
)

func clipBoxFixture(kind string, parts ...[]byte) []byte {
	body := bytes.Join(parts, nil)
	head := binary.BigEndian.AppendUint32(nil, uint32(len(body)+8))
	return append(append(head, kind...), body...)
}

func clipMediaFixture() []byte {
	box := clipBoxFixture
	avc := box("avc1", []byte{1})
	stsd := box("stsd", make([]byte, 8), avc)
	tkhd := box("tkhd", make([]byte, 12), []byte{0, 0, 0, 1})
	trak := box("trak", tkhd, box("mdia", box("minf", box("stbl", stsd))))
	moov := box("moov", trak)
	tfhd := box("tfhd", make([]byte, 4), []byte{0, 0, 0, 1})
	trun := box("trun", make([]byte, 4), []byte{0, 0, 0, 1})
	moof := box("moof", box("traf", tfhd, trun))
	return bytes.Join([][]byte{box("ftyp", []byte("isom")), moov, moof, box("mdat", []byte{1, 2, 3})}, nil)
}

type gatedClipRecorder struct {
	wrote  chan struct{}
	result error
}

func (r gatedClipRecorder) WriteClip(ctx context.Context, _ cs.SourceKey, _ time.Duration, dst io.Writer) error {
	media := clipMediaFixture()
	if _, err := dst.Write(media); err != nil {
		return err
	}
	r.wrote <- struct{}{}
	if r.result != nil {
		return r.result
	}
	<-ctx.Done()
	// An explicit Stop may interrupt a write at any byte.
	if _, err := dst.Write([]byte{0, 0, 0}); err != nil {
		return err
	}
	return ctx.Err()
}

type clipFixture struct {
	service *ClipService
	view    *CameraService
	ref     api.StreamRef
	path    string
	writer  context.Context
	reader  context.Context
	guest   context.Context
	wrote   chan struct{}
}

func newClipFixture(t *testing.T, failure error) clipFixture {
	t.Helper()
	parent, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	writer, reader, guest := WithPrincipal(parent, "operator"), WithPrincipal(parent, "replay"), WithPrincipal(parent, "guest")
	raw, err := config.Load(parent, "../../config/config.example.yaml")
	if err != nil {
		t.Fatal(err)
	}
	raw.Cameras = raw.Cameras[:1]
	ref := api.StreamRef{CameraID: raw.Cameras[0].ID, StreamID: "default"}
	raw.Access = nil
	for _, login := range []string{"operator", "replay", "guest"} {
		raw.Access = append(raw.Access, config.Access{Login: login, Grants: []config.Grant{{CameraID: ref.CameraID, Streams: []cs.StreamID{ref.StreamID}, View: true}}})
	}
	catalog, err := config.Prepare(parent, raw, config.RTSPProvider())
	if err != nil {
		t.Fatal(err)
	}
	catalog.Cameras[0].ManagedOwner = "operator"
	catalog.Cameras[0].Actions = config.ActionGrants{config.ActionCaptureClips: {"operator"}, config.ActionReplayMedia: {"replay"}}
	catalog.Cameras[0].Privacy = config.PrivacyOff
	backend := &privacyFixtureBackend{sessions: map[cs.SessionID]cs.SessionState{}}
	core, err := cs.NewService(backend, cs.ServiceOptions{}, rtsp.Strategy{})
	if err != nil {
		t.Fatal(err)
	}
	if err = core.Start(parent); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if closeErr := core.Close(context.Background()); closeErr != nil {
			t.Error(closeErr)
		}
	})
	v, err := NewCameraService(core, catalog, time.Second)
	if err != nil {
		t.Fatal(err)
	}
	if err = v.PublishCatalog(catalog, api.CatalogRevision{RuntimeEpoch: "epoch", Generation: 1}, []string{"operator"}, nil); err != nil {
		t.Fatal(err)
	}
	driver := &privacyFixtureDriver{phase: config.PrivacyOff}
	if err = v.resolveDevicePrivacy(writer, ref.CameraID, nil, driver, func(context.Context, config.PrivacyPhase) error { return nil }); err != nil {
		t.Fatal(err)
	}
	offer := api.CreateSessionRequest{Offer: api.SDPOffer{Type: "offer", SDP: "v=0\r\n"}}
	if _, err = v.CreateSession(writer, ref.CameraID, ref.StreamID, offer); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(3 * time.Second)
	for {
		status, statusErr := core.StreamStatus(parent, catalog.Cameras[0].Camera, ref.StreamID)
		if statusErr == nil && status.State == cs.StatePlaying {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("fixture livestream did not start", status.State, statusErr)
		}
		time.Sleep(5 * time.Millisecond)
	}
	wrote := make(chan struct{}, 1)
	service := NewClipService(v, gatedClipRecorder{wrote, failure}, nil)
	path := managedTestDir(t)
	if err = service.Open(parent, path, "clip-fixture"); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if closeErr := service.Close(context.Background()); closeErr != nil {
			t.Error(closeErr)
		}
	})
	return clipFixture{service, v, ref, path, writer, reader, guest, wrote}
}

func clipRequest() api.StartClipRequest {
	return api.StartClipRequest{Mutation: api.Mutation{OperationKey: randomManagementID(), RuntimeEpoch: "epoch"}, Seconds: 10}
}

func (f clipFixture) start(t *testing.T, request api.StartClipRequest) api.ClipCapture {
	t.Helper()
	start, err := f.service.Start(f.writer, f.ref, request)
	if err != nil {
		t.Fatal(err)
	}
	select {
	case <-f.wrote:
	case <-time.After(time.Second):
		t.Fatal("capture did not attach")
	}
	return start
}

func (f clipFixture) settled(t *testing.T, start api.ClipCapture) api.ClipCapture {
	t.Helper()
	deadline := start.Deadline.Add(2 * time.Second)
	if limit := time.Now().Add(3 * time.Second); limit.Before(deadline) {
		deadline = limit
	}
	for {
		current, err := f.service.Capture(f.writer, f.ref.CameraID, start.ID, false)
		if err != nil {
			t.Fatal(err)
		}
		if current.State == api.ClipFailed || current.State == api.ClipSaved {
			return current
		}
		if time.Now().After(deadline) {
			t.Fatal("capture did not settle")
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func (f clipFixture) save(t *testing.T) api.ClipCapture {
	t.Helper()
	started := f.start(t, clipRequest())
	if _, stopErr := f.service.Capture(f.writer, f.ref.CameraID, started.ID, true); stopErr != nil {
		t.Fatal(stopErr)
	}
	saved := f.settled(t, started)
	if saved.State != api.ClipSaved || saved.ClipID == "" {
		t.Fatal("clip was not saved", saved)
	}
	return saved
}

func TestClipStopPublishesOnlyCompleteFramesAndAllowsSeparateReplay(t *testing.T) {
	f := newClipFixture(t, nil)
	request := clipRequest()
	started := f.start(t, request)
	replayed, err := f.service.Start(f.writer, f.ref, request)
	if err != nil || replayed.ID != started.ID {
		t.Fatal("duplicate start did not resolve existing capture", err)
	}
	request.Seconds++
	if _, startErr := f.service.Start(f.writer, f.ref, request); api.ManagementPublicError(startErr).Error.Code != string(api.CodeOperationConflict) {
		t.Fatal("a changed duplicate start was accepted", startErr)
	}
	if list, listErr := f.service.List(f.reader, f.ref.CameraID); listErr != nil || len(list.Clips) != 0 {
		t.Fatal("uncommitted clip was listed", list, listErr)
	}
	if _, stopErr := f.service.Capture(f.guest, f.ref.CameraID, started.ID, true); cs.DescribeError(stopErr).Code != cs.CodeAccessDenied {
		t.Fatal("another viewer stopped recording", stopErr)
	}
	if _, stopErr := f.service.Capture(f.writer, f.ref.CameraID, started.ID, true); stopErr != nil {
		t.Fatal(stopErr)
	}
	saved := f.settled(t, started)
	if saved.State != api.ClipSaved {
		t.Fatal(saved)
	}
	list, err := f.service.List(f.reader, f.ref.CameraID)
	if err != nil || len(list.Clips) != 1 || list.Clips[0].Bytes != int64(len(clipMediaFixture())) {
		t.Fatal("wrong committed clip", list, err)
	}
	for _, actor := range []context.Context{f.writer, f.guest} {
		err = f.service.Play(actor, f.ref.CameraID, saved.ClipID, func(context.Context, api.Clip, io.ReadSeeker) error {
			t.Error("opened media with capture-only or live-view permission")
			return nil
		})
		if cs.DescribeError(err).Code != cs.CodeAccessDenied {
			t.Fatal(err)
		}
	}
	if _, err = f.service.Start(f.reader, f.ref, clipRequest()); cs.DescribeError(err).Code != cs.CodeAccessDenied {
		t.Fatal("replay grantee could capture", err)
	}
	if err = f.service.Play(f.reader, f.ref.CameraID, saved.ClipID, func(_ context.Context, _ api.Clip, reader io.ReadSeeker) error {
		data, readErr := io.ReadAll(reader)
		if !bytes.Equal(data, clipMediaFixture()) {
			t.Error("saved clip contained an incomplete fragment")
		}
		return readErr
	}); err != nil {
		t.Fatal(err)
	}
}

func TestClipDeadlineQuotaAndBackendFailure(t *testing.T) {
	t.Run("deadline", func(t *testing.T) {
		f := newClipFixture(t, nil)
		request := clipRequest()
		request.Seconds = 1
		started := f.start(t, request)
		saved := f.settled(t, started)
		if saved.State != api.ClipSaved {
			t.Fatal(saved)
		}
	})
	t.Run("quota", func(t *testing.T) {
		f := newClipFixture(t, nil)
		f.service.mu.Lock()
		f.service.store.bytes = maxClipStore - maxClipBytes + 1
		f.service.mu.Unlock()
		if _, err := f.service.Start(f.writer, f.ref, clipRequest()); cs.DescribeError(err).Code != cs.CodeCapacityExceeded {
			t.Fatal("did not reserve worst-case bytes", err)
		}
		w := clipWriter{file: io.Discard, bytes: maxClipBytes - 1}
		if n, err := w.Write([]byte{1, 2}); n != 0 || cs.DescribeError(err).Code != cs.CodeCapacityExceeded {
			t.Fatal("writer exceeded byte cap", n, err)
		}
	})
	t.Run("interruption", func(t *testing.T) {
		f := newClipFixture(t, cs.NewError(cs.CodeStreamUnavailable, nil))
		started := f.start(t, clipRequest())
		if result := f.settled(t, started); result.State != api.ClipFailed || result.ErrorCode != string(cs.CodeStreamUnavailable) {
			t.Fatal(result)
		}
		if list, err := f.service.List(f.reader, f.ref.CameraID); err != nil || len(list.Clips) != 0 {
			t.Fatal("partial media escaped", list, err)
		}
		state, statusErr := f.view.Status(f.writer, f.ref.CameraID, f.ref.StreamID)
		if statusErr != nil || state.State != cs.StatePlaying {
			t.Fatal("failed recording disturbed playback", state, statusErr)
		}
	})
}

func TestClipStoreRestartRetentionAndPrivateOwnership(t *testing.T) {
	f := newClipFixture(t, nil)
	saved := f.save(t)
	if err := f.service.Close(context.Background()); err != nil {
		t.Fatal(err)
	}
	owner, orphan := randomManagementID(), randomManagementID()
	for _, name := range []string{clipPart(owner), clipFile(orphan), "other-service.dat"} {
		if err := os.WriteFile(filepath.Join(f.path, name), []byte("fixture"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if other, err := openClipStore(context.Background(), f.path, "other-installation"); err == nil {
		t.Fatal("another installation claimed clip storage", other.state.Close())
	}
	store, err := openClipStore(context.Background(), f.path, "clip-fixture")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if closeErr := store.state.Close(); closeErr != nil {
			t.Error(closeErr)
		}
	})
	if len(store.index) != 1 || store.index[0].ID != saved.ClipID {
		t.Fatal("committed clip lost on restart", store.index)
	}
	for _, name := range []string{clipPart(owner), clipFile(orphan)} {
		if _, statErr := os.Stat(filepath.Join(f.path, name)); !errors.Is(statErr, os.ErrNotExist) {
			t.Fatal("owned orphan was not removed", name, statErr)
		}
	}
	if _, statErr := os.Stat(filepath.Join(f.path, "other-service.dat")); statErr != nil {
		t.Fatal("unowned file was removed", statErr)
	}
	retained := store.index[0]
	if err = store.expire(context.Background(), retained.ExpiresAt, map[string]int{retained.ID: 1}); err != nil || len(store.index) != 1 {
		t.Fatal("retention removed an open media file", err)
	}
	if err = store.expire(context.Background(), retained.ExpiresAt, nil); err != nil || len(store.index) != 0 || store.bytes != 0 {
		t.Fatal("expired clip still counts toward quota", err)
	}
	if _, err := os.Stat(filepath.Join(f.path, clipFile(retained.ID))); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("retention did not unlink owned media", err)
	}
}

func TestClipPrivacyCancelsCaptureAndReplayAndRecordsNoInterruptedClip(t *testing.T) {
	f := newClipFixture(t, nil)
	saved := f.save(t)
	active := f.start(t, clipRequest())
	reading, closed := make(chan struct{}), make(chan error, 1)
	go func() {
		closed <- f.service.Play(f.reader, f.ref.CameraID, saved.ClipID, func(ctx context.Context, _ api.Clip, reader io.ReadSeeker) error {
			close(reading)
			<-ctx.Done()
			_, err := reader.Read(make([]byte, 8))
			return err
		})
	}()
	select {
	case <-reading:
	case <-time.After(time.Second):
		t.Fatal("replay did not open")
	}
	driver := &privacyFixtureDriver{phase: config.PrivacyOff}
	enable := true
	if err := f.view.resolveDevicePrivacy(f.writer, f.ref.CameraID, &enable, driver, func(context.Context, config.PrivacyPhase) error { return nil }); err != nil {
		t.Fatal(err)
	}
	if err := <-closed; !errors.Is(err, context.Canceled) {
		t.Fatal("open clip read survived privacy", err)
	}
	if blocked := f.settled(t, active); blocked.State != api.ClipFailed || blocked.ErrorCode != string(cs.CodeCanceled) {
		t.Fatal("privacy published an interrupted clip", blocked)
	}
	if _, err := f.service.List(f.reader, f.ref.CameraID); cs.DescribeError(err).Code != cs.CodeAccessDenied {
		t.Fatal("clip list remained accessible during privacy", err)
	}
}

func TestClipOpenResponseRechecksRevokedGrant(t *testing.T) {
	f := newClipFixture(t, nil)
	saved := f.save(t)
	err := f.service.Play(f.reader, f.ref.CameraID, saved.ClipID, func(_ context.Context, _ api.Clip, r io.ReadSeeker) error {
		if _, err := r.Read(make([]byte, 16)); err != nil {
			t.Fatal(err)
		}
		// Inject a catalog change without signaling the reader to exercise the
		// authorization fallback independently of device-work cancellation.
		f.view.mu.Lock()
		state := *f.view.catalogState.Load()
		state.cameras = maps.Clone(state.cameras)
		camera := state.cameras[f.ref.CameraID]
		camera.Actions = camera.Actions.Clone()
		delete(camera.Actions, config.ActionReplayMedia)
		state.cameras[f.ref.CameraID] = camera
		f.view.catalogState.Store(&state)
		f.view.mu.Unlock()
		n, err := r.Read(make([]byte, 16))
		if n != 0 {
			t.Fatal("bytes delivered after revocation")
		}
		return err
	})
	if cs.DescribeError(err).Code != cs.CodeAccessDenied {
		t.Fatal(err)
	}
}

func TestClipBoundaryRequiresAVCVideoAndACompleteFragment(t *testing.T) {
	media := clipMediaFixture()
	for _, data := range [][]byte{
		media[:len(media)-1], []byte(strings.Replace(string(media), "avc1", "mp4a", 1)),
		[]byte("not an MP4"),
	} {
		if _, err := clipBoundary(bytes.NewReader(data), int64(len(data))); err == nil {
			t.Fatal("published incomplete or non-video MP4")
		}
	}
}
