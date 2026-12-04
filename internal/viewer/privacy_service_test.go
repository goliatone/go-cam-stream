package viewer

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/goliatone/go-cam-stream/config"
	"github.com/goliatone/go-cam-stream/data/api"
	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
	"github.com/goliatone/go-cam-stream/pkg/camstream/strategies/rtsp"
)

type stalledPrivacyRead struct {
	*privacyFixtureDriver
	entered chan struct{}
}

func (d stalledPrivacyRead) ReadPrivacy(ctx context.Context) (config.PrivacyPhase, error) {
	close(d.entered)
	<-ctx.Done()
	return "", ctx.Err()
}

func TestPrivacyServiceRecoversOriginalWriteAfterRestart(t *testing.T) {
	ctx := WithPrincipal(context.Background(), "owner")
	raw, err := config.Load(ctx, "../../config/config.example.yaml")
	if err != nil {
		t.Fatal(err)
	}
	raw.Cameras = raw.Cameras[:1]
	alias := raw.Cameras[0]
	alias.ID = "alias"
	raw.Cameras = append(raw.Cameras, alias)
	raw.Access = []config.Access{
		{Login: "owner", Grants: []config.Grant{{CameraID: "room1", Streams: []cs.StreamID{"default"}, View: true}}},
		{Login: "viewer", Grants: []config.Grant{{CameraID: "alias", Streams: []cs.StreamID{"default"}, View: true}}},
	}
	catalog, err := config.Prepare(ctx, raw, config.RTSPProvider())
	if err != nil {
		t.Fatal(err)
	}
	dir := managedTestDir(t)
	driver := &privacyFixtureDriver{phase: config.PrivacyOff}
	binding := PrivacyBinding{Config: config.TapoPrivacy{
		CameraID: "room1", StreamID: "default", PhysicalID: catalog.Cameras[0].Camera.PhysicalID,
		Address: catalog.Cameras[0].PlaybackAddress().Host, Identity: strings.Repeat("a", 64),
	}, Driver: driver}

	open := func(epoch string) (*PrivacyService, api.CatalogRevision) {
		t.Helper()
		core, err := cs.NewService(&privacyFixtureBackend{sessions: make(map[cs.SessionID]cs.SessionState)}, cs.ServiceOptions{}, rtsp.Strategy{})
		if err != nil {
			t.Fatal(err)
		}
		if err = core.Start(context.Background()); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = core.Close(context.Background()) })
		host, err := NewCameraService(core, catalog, time.Second)
		if err != nil {
			t.Fatal(err)
		}
		manager, err := NewPrivacyService(host, []PrivacyBinding{binding})
		if err != nil {
			t.Fatal(err)
		}
		revision := api.CatalogRevision{RuntimeEpoch: epoch, Generation: 1}
		if err = host.PublishCatalog(catalog, revision, []string{"owner"}, nil); err != nil {
			t.Fatal(err)
		}
		if err = manager.Open(ctx, dir, "privacy-proof"); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = manager.Close(ctx) })
		return manager, revision
	}

	manager, revision := open("first")
	guest := WithPrincipal(ctx, "viewer")
	if _, err = manager.Settings(guest, "room1"); cs.DescribeError(err).Code != cs.CodeAccessDenied {
		t.Fatalf("view-only privacy settings: %v", err)
	}
	offer := api.CreateSessionRequest{Offer: api.SDPOffer{Type: "offer", SDP: "v=0\r\n"}}
	requireAlias := func(s *PrivacyService, wanted cs.ErrorCode) {
		t.Helper()
		if _, err := s.viewer.CreateSession(guest, "alias", "default", offer); cs.DescribeError(err).Code != wanted {
			t.Fatalf("alias admission: got %v, want %s", err, wanted)
		}
	}
	requireAlias(manager, cs.CodeStreamUnavailable)
	manager.poll(ctx, manager.entries["room1"])
	requireAlias(manager, "")
	settings, err := manager.Settings(ctx, "room1")
	if err != nil || settings.State != api.PrivacyOff {
		t.Fatalf("initial verification: %+v %v", settings, err)
	}
	on := true
	req := api.SetDevicePrivacyRequest{Mutation: api.Mutation{OperationKey: strings.Repeat("b", 32), RuntimeEpoch: "first"},
		ExpectedRevision: settings.Revision, CatalogRevision: revision, Enabled: &on}
	driver.uncertain = true
	stalled := stalledPrivacyRead{privacyFixtureDriver: driver, entered: make(chan struct{})}
	entry := manager.entries["room1"]
	entry.Driver = stalled
	probed := make(chan struct{})
	go func() {
		manager.poll(ctx, entry)
		close(probed)
	}()
	<-stalled.entered
	if _, err = manager.Set(ctx, "room1", req); cs.DescribeError(err).Code != cs.CodeCameraUnreachable {
		t.Fatalf("lost write/readback: %v", err)
	}
	<-probed
	requireAlias(manager, cs.CodeStreamUnavailable)
	if err = manager.Close(ctx); err != nil {
		t.Fatal(err)
	}

	restarted, second := open("second")
	requireAlias(restarted, cs.CodeStreamUnavailable)
	stored, err := restarted.Settings(ctx, "room1")
	if err != nil || stored.State != api.PrivacyUnknown || stored.Operation == nil || stored.Operation.Outcome != privacyUnresolved {
		t.Fatalf("unresolved receipt after restart: %+v %v", stored, err)
	}
	driver.uncertain = false
	restarted.poll(ctx, restarted.entries["room1"])
	readback, err := restarted.Set(ctx, "room1", req)
	if err != nil || readback.State != api.PrivacyOn || readback.Operation == nil || readback.Operation.Outcome != "applied" || driver.writes != 1 {
		t.Fatalf("restart replay performed a second write: %+v %v writes=%d", readback, err, driver.writes)
	}
	requireAlias(restarted, cs.CodeStreamUnavailable)
	status, err := restarted.viewer.Status(guest, "alias", "default")
	if err != nil || status.State != cs.StateClosed || status.Error == nil || status.Error.Code != cs.CodeStreamUnavailable {
		t.Fatalf("private alias status: %+v %v", status, err)
	}

	off := false
	req = api.SetDevicePrivacyRequest{Mutation: api.Mutation{OperationKey: strings.Repeat("c", 32), RuntimeEpoch: "second"},
		ExpectedRevision: readback.Revision, CatalogRevision: second, Enabled: &off}
	restored, err := restarted.Set(ctx, "room1", req)
	if err != nil || restored.State != api.PrivacyOff || driver.writes != 2 {
		t.Fatalf("restore: %+v %v", restored, err)
	}
	requireAlias(restarted, "")
	entry = restarted.entries["room1"]
	restarted.viewer.mu.Lock()
	entry.offUntil = time.Now().Add(-time.Second)
	restarted.viewer.mu.Unlock()
	expiry, cancel := context.WithCancel(ctx)
	expired := make(chan struct{})
	go func() {
		restarted.expireOff(expiry, entry)
		close(expired)
	}()
	defer func() { cancel(); <-expired }()
	deadline := time.Now().Add(3 * time.Second)
	for {
		settings, err := restarted.Settings(ctx, "room1")
		if err != nil {
			t.Fatal(err)
		}
		if settings.State == api.PrivacyUnknown {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("stale off observation did not fence playback")
		}
		time.Sleep(25 * time.Millisecond)
	}
	requireAlias(restarted, cs.CodeStreamUnavailable)
	cancel()
	<-expired
	restarted.poll(ctx, entry)
	requireAlias(restarted, "")
	driver.phase = config.PrivacyOn // Out-of-band change, with an active alias viewer.
	restarted.poll(ctx, entry)
	requireAlias(restarted, cs.CodeStreamUnavailable)
}
