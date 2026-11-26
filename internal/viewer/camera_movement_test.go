package viewer_test

import (
	"context"
	"encoding/json"
	"net/netip"
	"strings"
	"testing"
	"time"

	"github.com/goliatone/go-cam-stream/config"
	"github.com/goliatone/go-cam-stream/data/api"
	"github.com/goliatone/go-cam-stream/internal/viewer"
	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
)

type movementCall struct {
	address   netip.AddrPort
	direction api.MoveDirection
}

type movementFake struct {
	calls   chan movementCall
	release <-chan struct{}
}

func (movementFake) Supports(config.MovementConnection) bool { return true }
func (m movementFake) Nudge(ctx context.Context, connection config.MovementConnection, direction api.MoveDirection) error {
	m.calls <- movementCall{connection.Endpoint, direction}
	if connection.Endpoint.Port() != 2020 {
		return nil
	}
	select {
	case <-m.release:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func TestStartupOperatorCanRecoverUnconfirmedStopFromSettings(t *testing.T) {
	_, core, _, catalog := fixture(t)
	camera := &catalog.Cameras[0]
	camera.Movement = &config.MovementBinding{Driver: config.MovementONVIF,
		Connection: config.MovementConnection{Endpoint: netip.MustParseAddrPort("192.168.1.2:2020")}}
	camera.Actions = config.ActionGrants{config.ActionMove: {"owner"}}
	cameras, err := viewer.NewCameraService(core, catalog, time.Second)
	if err != nil {
		t.Fatal(err)
	}
	revision := api.CatalogRevision{RuntimeEpoch: "epoch", Generation: 1}
	if err := cameras.PublishCatalog(catalog, revision, nil, nil); err != nil {
		t.Fatal(err)
	}
	driver := &movementVerifierFake{moveErr: cs.NewError(cs.CodeCleanupIncomplete, nil)}
	cameras.RegisterMovementAdapters(map[string]viewer.CameraMover{config.MovementONVIF: driver})
	policy, err := viewer.NewManagementPolicy(config.Management{}, "installation")
	if err != nil {
		t.Fatal(err)
	}
	secrets := viewer.NewManagedSecrets(nil)
	t.Cleanup(secrets.Close)
	service, err := viewer.NewCameraManagementService(viewer.ManagementOptions{
		Core: core, Viewer: cameras, Policy: policy, Secrets: secrets, Epoch: "epoch",
		CleanupTimeout: time.Second, MaxSources: 4,
	})
	if err != nil {
		t.Fatal(err)
	}
	ctx, id := actor("owner"), camera.Camera.ID
	assertCode(t, cameras.Move(ctx, id, api.MoveLeft), cs.CodeCleanupIncomplete)
	blocked, err := cameras.Camera(ctx, id)
	if err != nil || blocked.CanMove || !blocked.CanConfigureMovement {
		t.Fatalf("startup movement settings vanished during recovery: %+v %v", blocked, err)
	}
	other, err := cameras.Camera(actor("alice"), id)
	if err != nil || other.CanConfigureMovement {
		t.Fatalf("ungranted viewer received recovery controls: %+v %v", other, err)
	}
	settings, err := service.MovementSettings(ctx, id)
	if err != nil || !settings.ReadOnly || settings.State != api.FeatureTemporarilyUnavailable {
		t.Fatalf("startup Settings did not report the unavailable control: %+v %v", settings, err)
	}
	draft, err := service.CreateMovementDraft(ctx, id, api.CreateMovementDraftRequest{Mutation: mutation(1), CatalogRevision: revision})
	if err != nil {
		t.Fatal(err)
	}
	checked, err := service.CheckMovementDraft(ctx, id, draft.ID, api.MovementDraftAction{Mutation: mutation(2), ExpectedRevision: draft.Revision})
	if err != nil || !checked.ReadOnly || !checked.Checked || driver.stopCalls != 1 {
		t.Fatalf("startup Settings could not recover the verified target: %+v %v", checked, err)
	}
	unblocked, err := cameras.Camera(ctx, id)
	if err != nil || !unblocked.CanMove {
		t.Fatalf("movement stayed unavailable after confirmed Stop: %+v %v", unblocked, err)
	}
}

func TestMovementUsesCameraGrantAndSerializesAliases(t *testing.T) {
	_, core, _, catalog := fixture(t)
	endpoints := []string{"192.168.1.2:2020", "192.168.1.2:2021", "192.168.1.2:2022"}
	for i := range catalog.Cameras {
		item := &catalog.Cameras[i]
		item.Movement = &config.MovementBinding{
			Driver: config.MovementONVIF, Connection: config.MovementConnection{Endpoint: netip.MustParseAddrPort(endpoints[i])},
			InvertPan: item.Camera.ID == "room2",
		}
		item.Actions = config.ActionGrants{config.ActionMove: {"owner"}}
		identity := "onvif:room1"
		if item.Camera.ID == "room1" {
			item.Actions[config.ActionMove] = append(item.Actions[config.ActionMove], "partial")
		} else if item.Camera.ID == "room2" {
			identity = "onvif:room2"
		}
		item.Association = config.DeviceAssociation{Key: config.VerifiedControlKey(identity), Identity: identity, Revision: "v1"}
	}
	service, err := viewer.NewCameraService(core, catalog, time.Second)
	if err != nil {
		t.Fatal(err)
	}
	release := make(chan struct{})
	defer close(release)
	mover := movementFake{calls: make(chan movementCall, 3), release: release}
	service.RegisterMovementAdapters(map[string]viewer.CameraMover{config.MovementONVIF: mover})
	for _, login := range []string{"alice", "partial"} {
		assertCode(t, service.Move(actor(login), "room1", api.MoveLeft), cs.CodeAccessDenied)
	}
	assertCode(t, service.Move(actor("owner"), "missing", api.MoveLeft), cs.CodeAccessDenied)
	assertCode(t, service.Move(actor("owner"), "room1", "zoom"), cs.CodeInvalidArgument)
	for _, login := range []string{"owner", "alice"} {
		camera, err := service.Camera(actor(login), "room1")
		if err != nil || camera.CanMove != (login == "owner") {
			t.Fatalf("wrong movement capability for %s: %v, %v", login, camera.CanMove, err)
		}
		raw, err := json.Marshal(camera)
		if err != nil || strings.Contains(string(raw), "192.168.1.2") || strings.Contains(string(raw), string(catalog.Cameras[0].Association.Key)) {
			t.Fatalf("private control data in camera result: %s, %v", raw, err)
		}
	}
	ctx, cancel := context.WithCancel(actor("owner"))
	defer cancel()
	done := make(chan error, 1)
	go func() { done <- service.Move(ctx, "room1", api.MoveLeft) }()
	select {
	case call := <-mover.calls:
		if want := (movementCall{netip.MustParseAddrPort("192.168.1.2:2020"), api.MoveLeft}); call != want {
			t.Fatalf("selected wrong movement target: %v", call)
		}
	case err := <-done:
		t.Fatalf("first movement did not start: %v", err)
	}
	assertCode(t, service.Move(actor("owner"), "hall", api.MoveUp), cs.CodeConflict)
	if err := service.Move(actor("owner"), "room2", api.MoveRight); err != nil {
		t.Fatal(err)
	}
	if call := <-mover.calls; call != (movementCall{netip.MustParseAddrPort("192.168.1.2:2021"), api.MoveLeft}) {
		t.Fatalf("selected wrong second camera: %v", call)
	}
	cancel()
	assertCode(t, <-done, cs.CodeCanceled)

	catalog.Cameras[1].Association = config.DeviceAssociation{}
	ambiguous, err := viewer.NewCameraService(core, catalog, time.Second)
	if err != nil {
		t.Fatal(err)
	}
	ambiguous.RegisterMovementAdapters(map[string]viewer.CameraMover{config.MovementONVIF: mover})
	for _, id := range []cs.CameraID{"room1", "room2", "hall"} {
		if camera, err := ambiguous.Camera(actor("owner"), id); err != nil || camera.CanMove {
			t.Fatalf("ambiguous binding exposed movement for %s: %v, %v", id, camera.CanMove, err)
		}
		assertCode(t, ambiguous.Move(actor("owner"), id, api.MoveLeft), cs.CodeAccessDenied)
	}
}
