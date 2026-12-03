package app

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/goliatone/go-cam-stream/config"
	"github.com/goliatone/go-cam-stream/data/api"
	"github.com/goliatone/go-cam-stream/internal/viewer"
	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
)

func TestManagementEmptyHostAdmissionAndPrivateState(t *testing.T) {
	cfg := testConfig(t)
	cfg.Cameras = nil
	cfg.Access = nil
	cfg.Management = config.Management{Enabled: true, Principals: []string{"manager"}}
	backend := newBackend()
	c, err := New(cfg, Dependencies{Backend: backend, Runtime: backend, Providers: config.DefaultProviders(), VerifyClean: func(context.Context) error { return nil }})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if e := c.Close(context.Background()); e != nil {
			t.Error(e)
		}
	})
	c.lock, err = acquireInstallation(cfg.Backend.RuntimeDir, cfg.InstallationID)
	if err != nil {
		t.Fatal(err)
	}
	if err = c.loadManagement(context.Background()); err != nil {
		t.Fatal(err)
	}
	request := func(login, path string) *httptest.ResponseRecorder {
		r := httptest.NewRequestWithContext(context.Background(), "GET", cfg.Origin+path, nil)
		r.RemoteAddr = "127.0.0.1:1234"
		r.Header.Set(api.ServeLoginHeader, login)
		out := httptest.NewRecorder()
		c.server.Handler.ServeHTTP(out, r)
		return out
	}
	out := request("manager", api.CapabilitiesPath)
	var caps api.Capabilities
	if out.Code != 200 || json.Unmarshal(out.Body.Bytes(), &caps) != nil || !caps.CanManageCameras {
		t.Fatal("empty manager denied", out.Code)
	}
	if out = request("manager", "/api/cameras"); out.Code != 200 {
		t.Fatal("empty catalog denied", out.Code)
	}
	if out = request("other", api.CapabilitiesPath); out.Code != 403 {
		t.Fatal("unconfigured principal admitted", out.Code)
	}
	// Worker retirement cannot touch durable state ownership.
	if err = c.lock.retireWorkers(); err != nil {
		t.Fatal(err)
	}
	root, err := filepath.EvalSymlinks(cfg.Backend.RuntimeDir)
	if err != nil {
		t.Fatal(err)
	}
	directory := filepath.Join(root, "managed-state")
	info, err := os.Stat(directory)
	if err != nil || info.Mode().Perm() != 0700 {
		t.Fatal("private state directory")
	}
	if _, err = viewer.OpenPrivateState(context.Background(), directory, cfg.InstallationID); err == nil {
		t.Fatal("second owner acquired state")
	}
}

func TestManagementStateCannotLiveInWorkerTree(t *testing.T) {
	cfg := testConfig(t)
	for _, suffix := range []string{"workers", "workers/cameras"} {
		cfg.Management.StateDir = filepath.Join(cfg.Backend.RuntimeDir, suffix)
		if cfg.Validate() == nil {
			t.Fatal("state can be deleted by worker retirement")
		}
	}
}

func TestCorruptManagedStateStopsHostBeforeAdmission(t *testing.T) {
	cfg := testConfig(t)
	cfg.Cameras = nil
	cfg.Access = nil
	cfg.Management = config.Management{Enabled: true, Principals: []string{"manager"}}
	if err := os.MkdirAll(cfg.Backend.RuntimeDir, 0700); err != nil {
		t.Fatal(err)
	}
	root, err := filepath.EvalSymlinks(cfg.Backend.RuntimeDir)
	if err != nil {
		t.Fatal(err)
	}
	store, err := viewer.OpenPrivateState(context.Background(), filepath.Join(root, "managed-state"), cfg.InstallationID)
	if err != nil {
		t.Fatal(err)
	}
	if err = store.Close(); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(root, "managed-state", "managed-state.json"), []byte("truncated"), 0600); err != nil {
		t.Fatal(err)
	}
	backend := newBackend()
	c, err := New(cfg, Dependencies{Backend: backend, Runtime: backend, Providers: config.DefaultProviders(), VerifyClean: func(context.Context) error { return nil }})
	if err != nil {
		t.Fatal(err)
	}
	bound := false
	c.onListen = func(error) { bound = true }
	if err = c.Run(context.Background()); err == nil || bound || c.ready.Load() {
		t.Fatal("corrupt state admitted host")
	}
	lock, err := acquireInstallation(cfg.Backend.RuntimeDir, cfg.InstallationID)
	if err != nil {
		t.Fatal("startup retained ownership", err)
	}
	if err = lock.Close(); err != nil {
		t.Fatal(err)
	}
}

func TestStartupAppliesRemovalsBeforeValidatingReplacementYAML(t *testing.T) {
	ctx := context.Background()
	cfg := testConfig(t)
	cfg.Limits.MaxSources = 1
	cfg.Cameras = cfg.Cameras[:1:1]
	cfg.Access = []config.Access{{Login: "owner", Grants: []config.Grant{
		{CameraID: "room1", Streams: []cs.StreamID{"default"}, View: true},
	}}}
	cfg.Management = config.Management{Enabled: true, Principals: []string{"owner"}}

	load := func(raw config.Config) (*Controller, error) {
		t.Helper()
		backend := newBackend()
		c, err := New(raw, Dependencies{Backend: backend, Runtime: backend, Providers: config.DefaultProviders(), VerifyClean: func(context.Context) error { return nil }})
		if err != nil {
			t.Fatal(err)
		}
		c.lock, err = acquireInstallation(raw.Backend.RuntimeDir, raw.InstallationID)
		if err != nil {
			t.Fatal(err)
		}
		return c, c.loadManagement(ctx)
	}
	replacement := cfg
	replacement.Cameras = append(replacement.Cameras, cfg.Cameras[0])
	replacement.Cameras[1].ID, replacement.Cameras[1].PhysicalID = "replacement", "replacement"
	replacement.Access = []config.Access{{Login: "owner", Grants: []config.Grant{
		{CameraID: "room1", Streams: []cs.StreamID{"default"}, View: true},
		{CameraID: "replacement", Streams: []cs.StreamID{"default"}, View: true},
	}}}
	// The replacement reuses the endpoint with a new physical identity while
	// the old definition remains in YAML. Reject it until the removal commits.
	unfiltered, err := load(replacement)
	if cs.DescribeError(err).Code != cs.CodeInvalidArgument {
		t.Fatalf("conflicting YAML without an exclusion: %v", err)
	}
	if closeErr := unfiltered.Close(ctx); closeErr != nil {
		t.Fatal(closeErr)
	}

	c, err := load(cfg)
	if err != nil {
		t.Fatal(err)
	}
	var settings api.CameraSettings
	out := rawRequest(c, "GET", "/api/cameras/room1/settings", "owner", "", "", "")
	if out.Code != 200 || json.Unmarshal(out.Body.Bytes(), &settings) != nil {
		t.Fatalf("read YAML camera settings: %d %s", out.Code, out.Body)
	}
	req := api.RemoveCameraRequest{CatalogRevision: settings.CatalogRevision,
		Mutation: api.Mutation{RuntimeEpoch: settings.CatalogRevision.RuntimeEpoch, OperationKey: "0123456789abcdef0123456789abcdef"}}
	body, err := json.Marshal(req)
	if err != nil {
		t.Fatal(err)
	}
	out = rawRequest(c, "DELETE", "/api/cameras/room1", "owner", tokenFor(t, c, "owner"), cfg.Origin, string(body))
	if out.Code != 200 {
		t.Fatalf("remove YAML camera: %d %s", out.Code, out.Body)
	}
	if closeErr := c.Close(ctx); closeErr != nil {
		t.Fatal(closeErr)
	}

	replacement.Management.Enabled = false
	restarted, err := load(replacement)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if closeErr := restarted.Close(ctx); closeErr != nil {
			t.Error(closeErr)
		}
	}()
	var list api.CameraList
	out = rawRequest(restarted, "GET", "/api/cameras", "owner", "", "", "")
	if out.Code != 200 || json.Unmarshal(out.Body.Bytes(), &list) != nil || len(list.Cameras) != 1 || list.Cameras[0].ID != "replacement" {
		t.Fatalf("effective startup catalog: %d %s", out.Code, out.Body)
	}
}
