//go:build linux || darwin

package app

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/goliatone/go-cam-stream/config"
	"github.com/goliatone/go-cam-stream/data/api"
	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
)

type clipHTTPBackend struct {
	*testBackend
	attached chan struct{}
}

func (b *clipHTTPBackend) WriteClip(ctx context.Context, _ cs.SourceKey, _ time.Duration, dst io.Writer) error {
	box := func(kind string, parts ...[]byte) []byte {
		body := bytes.Join(parts, nil)
		return append(append(binary.BigEndian.AppendUint32(nil, uint32(len(body)+8)), kind...), body...)
	}
	track := []byte{0, 0, 0, 1}
	stsd := box("stsd", make([]byte, 8), box("avc1"))
	moov := box("moov", box("trak", box("tkhd", make([]byte, 12), track),
		box("mdia", box("minf", box("stbl", stsd)))))
	moof := box("moof", box("traf", box("tfhd", make([]byte, 4), track), box("trun", make([]byte, 4), track)))
	if _, err := dst.Write(bytes.Join([][]byte{box("ftyp"), moov, moof, box("mdat", make([]byte, 128<<10))}, nil)); err != nil {
		return err
	}
	close(b.attached)
	<-ctx.Done()
	return ctx.Err()
}

func TestClipHTTPCaptureAndDirectRangeAuthorization(t *testing.T) {
	cfg := testConfig(t)
	cfg.ClipsEnabled = true
	cfg.Management.Enabled = true
	cfg.Management.Principals = []string{"owner"}
	cfg.ClipAccess = []config.ClipAccess{{CameraID: "room1", Capture: []string{"owner"}, Replay: []string{"alice"}}}
	backend := &clipHTTPBackend{newBackend(), make(chan struct{})}
	controller, err := New(cfg, Dependencies{Backend: backend, Runtime: backend, Providers: []config.Provider{config.RTSPProvider()},
		VerifyClean: func(context.Context) error { return nil }})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- controller.Run(ctx) }()
	t.Cleanup(func() {
		cancel()
		if err := <-done; err != nil {
			t.Error(err)
		}
	})
	eventually(t, controller.ready.Load)
	owner := tokenFor(t, controller, "owner")
	alice := tokenFor(t, controller, "alice")
	base := "/api/cameras/room1"
	req := func(method, path, actor, token, body string) *httptest.ResponseRecorder {
		t.Helper()
		return rawRequest(controller, method, path, actor, token, "", body)
	}
	expect := func(response *httptest.ResponseRecorder, code int) {
		t.Helper()
		if response.Code != code {
			t.Fatalf("HTTP %d, want %d: %s", response.Code, code, response.Body.String())
		}
	}
	var catalog api.CameraList
	response := req("GET", "/api/cameras", "owner", "", "")
	expect(response, 200)
	if err := json.Unmarshal(response.Body.Bytes(), &catalog); err != nil || catalog.Revision == nil {
		t.Fatal("catalog revision unavailable", err)
	}
	body, marshalErr := json.Marshal(api.StartClipRequest{Mutation: api.Mutation{RuntimeEpoch: catalog.Revision.RuntimeEpoch, OperationKey: strings.Repeat("a", 32)}, Seconds: 20})
	if marshalErr != nil {
		t.Fatal(marshalErr)
	}
	start := base + "/streams/default/clip-captures"
	expect(req("POST", start, "owner", "", string(body)), http.StatusForbidden)
	expect(req("POST", start, "alice", alice, string(body)), http.StatusForbidden)
	expect(req("POST", start, "owner", owner, string(body)), http.StatusServiceUnavailable)
	expect(req("POST", base+"/streams/default/sessions", "owner", owner, `{"offer":{"type":"offer","sdp":"v=0\r\n"}}`), http.StatusCreated)
	eventually(t, func() bool {
		r := req("GET", base+"/streams/default/status", "owner", "", "")
		var status api.StreamStatus
		return json.Unmarshal(r.Body.Bytes(), &status) == nil && status.State == cs.StatePlaying
	})
	response = req("POST", start, "owner", owner, string(body))
	expect(response, 200)
	var status api.ClipCapture
	if err := json.Unmarshal(response.Body.Bytes(), &status); err != nil || status.State != api.ClipRecording {
		t.Fatal(status, err)
	}
	select {
	case <-backend.attached:
	case <-time.After(time.Second):
		t.Fatal("recorder did not attach")
	}
	capture := base + "/clip-captures/" + status.ID
	expect(req("POST", capture+"/stop", "alice", alice, ""), http.StatusForbidden)
	expect(req("POST", capture+"/stop", "owner", owner, ""), http.StatusOK)
	eventually(t, func() bool {
		response = req("GET", capture, "owner", "", "")
		return json.Unmarshal(response.Body.Bytes(), &status) == nil && status.State == api.ClipSaved
	})
	media := base + "/clips/" + status.ClipID + "/media"
	for _, actor := range []string{"", "owner", "bob"} {
		expect(req("GET", media, actor, "", ""), http.StatusForbidden)
		expect(req("HEAD", media, actor, "", ""), http.StatusForbidden)
	}
	expect(req("GET", strings.Replace(media, "/room1/", "/hall/", 1), "alice", "", ""), http.StatusForbidden)

	response = req("GET", base+"/clips", "alice", "", "")
	expect(response, 200)
	var list api.ClipList
	if err := json.Unmarshal(response.Body.Bytes(), &list); err != nil || len(list.Clips) != 1 || list.Clips[0].ID != status.ClipID {
		t.Fatal("saved clip absent from authorized list", list, err)
	}
	response = req("HEAD", media, "alice", "", "")
	expect(response, 200)
	if response.Body.Len() != 0 || response.Header().Get("Content-Type") != "video/mp4" || !strings.Contains(response.Header().Get("Cache-Control"), "no-store") {
		t.Fatal("incorrect media HEAD", response)
	}
	rangeReq := httptest.NewRequestWithContext(ctx, http.MethodGet, cfg.Origin+media, nil)
	rangeReq.RemoteAddr = "127.0.0.1:3456"
	rangeReq.Header.Set(api.ServeLoginHeader, "alice")
	rangeReq.Header.Set("Range", "bytes=0-7")
	response = httptest.NewRecorder()
	controller.server.Handler.ServeHTTP(response, rangeReq)
	expect(response, http.StatusPartialContent)
	if response.Body.Len() != 8 || !strings.HasPrefix(response.Header().Get("Content-Range"), "bytes 0-7/") {
		t.Fatal("invalid range", response)
	}

	rangeReq.Header.Set("Range", "bytes=0-")
	entered, release := make(chan struct{}), make(chan struct{})
	resume := sync.OnceFunc(func() { close(release) })
	defer resume()
	blocked := &clipRangeWriter{ResponseRecorder: httptest.NewRecorder(), entered: entered, resume: release}
	finished := make(chan any, 1)
	go func() {
		defer func() { finished <- recover() }()
		controller.server.Handler.ServeHTTP(blocked, rangeReq)
	}()
	select {
	case <-entered:
	case <-time.After(time.Second):
		t.Fatal("range delivery did not start")
	}
	remove, marshalErr := json.Marshal(api.RemoveCameraRequest{
		Mutation:        api.Mutation{RuntimeEpoch: catalog.Revision.RuntimeEpoch, OperationKey: strings.Repeat("b", 32)},
		CatalogRevision: *catalog.Revision, StopViewers: true,
	})
	if marshalErr != nil {
		t.Fatal(marshalErr)
	}
	expect(req("DELETE", base, "owner", owner, string(remove)), http.StatusOK)
	resume()
	select {
	case result := <-finished:
		if aborted, ok := result.(error); !ok || !errors.Is(aborted, http.ErrAbortHandler) ||
			blocked.writes != 1 || blocked.Body.Len() >= int(list.Clips[0].Bytes) {
			t.Fatal("open range continued after camera removal", result, blocked.writes, blocked.Body.Len())
		}
	case <-time.After(time.Second):
		t.Fatal("revoked range did not terminate")
	}
	expect(req("GET", media, "alice", "", ""), http.StatusForbidden)
}

type clipRangeWriter struct {
	*httptest.ResponseRecorder
	entered, resume chan struct{}
	writes          int
}

func (w *clipRangeWriter) Write(p []byte) (int, error) {
	w.writes++
	n, err := w.ResponseRecorder.Write(p)
	if w.writes == 1 {
		close(w.entered)
		<-w.resume
	}
	return n, err
}
