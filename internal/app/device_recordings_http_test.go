//go:build linux || darwin

package app

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/goliatone/go-cam-stream/config"
	"github.com/goliatone/go-cam-stream/data/api"
	"github.com/goliatone/go-cam-stream/internal/viewer"
)

type deviceArchiveFixture struct {
	start  time.Time
	closed atomic.Int32
	shift  atomic.Bool
}

func (f *deviceArchiveFixture) List(_ context.Context, query viewer.DeviceRecordingSearch, limit int) ([]viewer.DeviceRecordingEntry, error) {
	if query.From.Day() == 2 {
		return nil, api.ManagementFailure(api.CodeStorageUnavailable)
	}
	var entries []viewer.DeviceRecordingEntry
	firstEntry := 0
	if f.shift.Load() {
		firstEntry = -1
	}
	for i := firstEntry; i < 51; i++ {
		start := f.start.Add(-time.Duration(i) * time.Minute)
		entry := viewer.DeviceRecordingEntry{
			Token: fmt.Sprintf("rtsp://private-url/device-token-%d", i), StartedAt: start, EndedAt: start.Add(time.Minute),
		}
		if !start.Before(query.From) && start.Before(query.To) && (query.Before == nil || entry.Compare(*query.Before) < 0) {
			entries = append(entries, entry)
		}
	}
	first := min(query.Offset, len(entries))
	return entries[first:min(first+limit, len(entries))], nil
}

func (f *deviceArchiveFixture) Open(_ context.Context, token string) (io.ReadSeekCloser, error) {
	if token != "rtsp://private-url/device-token-0" {
		return nil, errors.New("unexpected device token")
	}
	return &countedReplay{Reader: bytes.NewReader(make([]byte, 128<<10)), closed: &f.closed}, nil
}

type countedReplay struct {
	*bytes.Reader
	closed *atomic.Int32
}

func (r *countedReplay) Close() error {
	r.closed.Add(1)
	return nil
}

func TestDeviceRecordingsHTTPListAndRevokedRange(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	cfg := testConfig(t)
	cfg.Management.Enabled = true
	cfg.Management.Principals = []string{"owner"}
	catalog, err := config.Prepare(ctx, cfg, config.RTSPProvider())
	if err != nil {
		t.Fatal(err)
	}
	backend := newBackend()
	fixture := &deviceArchiveFixture{start: time.Date(2025, 1, 1, 11, 0, 0, 0, time.UTC)}
	ref := api.StreamRef{CameraID: "room1", StreamID: "default"}
	controller, err := New(cfg, Dependencies{Backend: backend, Runtime: backend,
		Providers: []config.Provider{config.RTSPProvider()}, VerifyClean: func(context.Context) error { return nil },
		DeviceRecordings: []viewer.DeviceRecordingBinding{{Ref: ref, Source: catalog.Cameras[0].Sources[ref.StreamID], Replay: []string{"alice"}, Adapter: fixture}},
	})
	if err != nil {
		t.Fatal(err)
	}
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
	expect := func(response *httptest.ResponseRecorder, want int) {
		t.Helper()
		if response.Code != want {
			t.Fatalf("HTTP %d, want %d: %s", response.Code, want, response.Body.String())
		}
	}
	get := func(path, actor string) *httptest.ResponseRecorder {
		return rawRequest(controller, http.MethodGet, path, actor, "", "", "")
	}
	const base = "/api/cameras/room1"
	const recordings = base + "/device-recordings"
	query := "?" + url.Values{"from": {"2025-01-01T00:00:00Z"}, "to": {"2025-01-01T12:00:00Z"}}.Encode()
	for _, actor := range []string{"", "bob", "owner"} {
		expect(get(recordings+query, actor), http.StatusForbidden)
		if actor != "" && strings.Contains(get("/api/cameras", actor).Body.String(), "can_replay_device_recordings") {
			t.Fatal("archive capability leaked to an ungranted caller")
		}
	}
	if !strings.Contains(get("/api/cameras", "alice").Body.String(), `"can_replay_device_recordings":true`) {
		t.Fatal("archive capability absent for grantee")
	}
	expect(get(recordings+"?from=not-a-time", "alice"), http.StatusBadRequest)
	expect(get(recordings+query+"&offset=-1", "alice"), http.StatusBadRequest)
	response := get(recordings+strings.ReplaceAll(query, "01-01", "01-02"), "alice")
	expect(response, http.StatusServiceUnavailable)
	if !strings.Contains(response.Body.String(), `"storage_unavailable"`) {
		t.Fatal("storage failure was not classified", response.Body.String())
	}
	readPage := func(path string) api.DeviceRecordingList {
		t.Helper()
		response := get(path, "alice")
		expect(response, http.StatusOK)
		if strings.Contains(response.Body.String(), "private-url") {
			t.Fatal("device token leaked in list")
		}
		var page api.DeviceRecordingList
		if err := json.Unmarshal(response.Body.Bytes(), &page); err != nil {
			t.Fatal(err)
		}
		return page
	}
	page := readPage(recordings + query)
	if len(page.Recordings) != 50 || page.NextOffset == nil || *page.NextOffset != 50 || page.NextCursor == "" || page.Recordings[0].Origin != "camera" {
		t.Fatal("unexpected archive page", page)
	}
	if second := readPage(recordings + query + "&offset=50"); len(second.Recordings) != 1 || second.NextOffset != nil {
		t.Fatal("unexpected second archive page", second)
	}
	cursor := "&cursor=" + url.QueryEscape(page.NextCursor)
	fixture.shift.Store(true)
	if second := readPage(recordings + query + cursor); len(second.Recordings) != 1 || second.NextCursor != "" ||
		!second.Recordings[0].StartedAt.Equal(fixture.start.Add(-50*time.Minute)) {
		t.Fatal("cursor skipped or repeated footage after a new item appeared", second)
	}
	expect(get(recordings+query+cursor, "bob"), http.StatusForbidden)
	expect(get(recordings+query+cursor+"&offset=0", "alice"), http.StatusBadRequest)
	expect(get(recordings+strings.Replace(query, "12%3A", "13%3A", 1)+cursor, "alice"), http.StatusBadRequest)
	if empty := readPage(recordings + "?from=2025-01-01T12%3A00%3A00Z&to=2025-01-01T13%3A00%3A00Z"); len(empty.Recordings) != 0 {
		t.Fatal("recordings escaped the requested time window", empty)
	}
	media := recordings + "/" + page.Recordings[0].ID + "/media"
	for _, actor := range []string{"", "bob", "owner"} {
		expect(get(media, actor), http.StatusForbidden)
		expect(rawRequest(controller, http.MethodHead, media, actor, "", "", ""), http.StatusForbidden)
	}
	expect(get(strings.Replace(media, "/room1/", "/hall/", 1), "alice"), http.StatusForbidden)
	expect(rawRequest(controller, http.MethodHead, media, "alice", "", "", ""), http.StatusOK)
	request := httptest.NewRequestWithContext(ctx, http.MethodGet, cfg.Origin+media, nil)
	request.RemoteAddr = "127.0.0.1:3456"
	request.Header.Set(api.ServeLoginHeader, "alice")
	request.Header.Set("Range", "bytes=0-7")
	response = httptest.NewRecorder()
	controller.server.Handler.ServeHTTP(response, request)
	expect(response, http.StatusPartialContent)
	if response.Body.Len() != 8 || response.Header().Get("Cache-Control") != "private, no-store" {
		t.Fatal("incorrect private media response", response)
	}
	request.Header.Set("Range", "bytes=0-")
	entered, release := make(chan struct{}), make(chan struct{})
	resume := sync.OnceFunc(func() { close(release) })
	defer resume()
	w := &clipRangeWriter{ResponseRecorder: httptest.NewRecorder(), entered: entered, resume: release}
	finished := make(chan any, 1)
	go func() {
		defer func() { finished <- recover() }()
		controller.server.Handler.ServeHTTP(w, request)
	}()
	select {
	case <-entered:
	case <-time.After(time.Second):
		t.Fatal("archive range did not start")
	}
	var list api.CameraList
	if err := json.Unmarshal(get("/api/cameras", "owner").Body.Bytes(), &list); err != nil || list.Revision == nil {
		t.Fatal("catalog revision unavailable", err)
	}
	remove, err := json.Marshal(api.RemoveCameraRequest{CatalogRevision: *list.Revision, StopViewers: true,
		Mutation: api.Mutation{RuntimeEpoch: list.Revision.RuntimeEpoch, OperationKey: strings.Repeat("b", 32)},
	})
	if err != nil {
		t.Fatal(err)
	}
	expect(rawRequest(controller, http.MethodDelete, base, "owner", owner, "", string(remove)), http.StatusOK)
	resume()
	select {
	case result := <-finished:
		if aborted, ok := result.(error); !ok || !errors.Is(aborted, http.ErrAbortHandler) || w.writes != 1 || fixture.closed.Load() != 3 {
			t.Fatal("revoked replay continued or leaked an open reader", result, w.writes, fixture.closed.Load())
		}
	case <-time.After(time.Second):
		t.Fatal("revoked archive replay did not terminate")
	}
	expect(get(media, "alice"), http.StatusForbidden)
}
