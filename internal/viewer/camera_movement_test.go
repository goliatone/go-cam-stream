package viewer_test

import (
	"context"
	"net/netip"
	"testing"

	"github.com/goliatone/go-cam-stream/config"
	"github.com/goliatone/go-cam-stream/data/api"
	"github.com/goliatone/go-cam-stream/internal/viewer"
	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
)

type movementCall struct {
	camera    cs.CameraID
	address   netip.AddrPort
	direction api.MoveDirection
}

type movementFake struct {
	calls   chan movementCall
	release <-chan struct{}
}

func (movementFake) Supports(cs.Camera, netip.Addr) bool { return true }
func (m movementFake) Nudge(ctx context.Context, camera cs.Camera, address netip.AddrPort, direction api.MoveDirection) error {
	m.calls <- movementCall{camera.ID, address, direction}
	if camera.ID != "room1" {
		return nil
	}
	select {
	case <-m.release:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func TestMovementUsesCameraGrantAndSerializesAliases(t *testing.T) {
	service, _, _, _ := fixture(t)
	release := make(chan struct{})
	defer close(release)
	mover := movementFake{calls: make(chan movementCall, 3), release: release}
	service.ConfigureMovement([]config.CameraMovement{
		{CameraID: "room1", Driver: config.MovementONVIF, Address: "192.168.1.2", Port: 2020, Operators: []string{"owner", "partial"}},
		{CameraID: "hall", Driver: config.MovementONVIF, Address: "192.168.1.2", Port: 2020, Operators: []string{"owner"}},
		{CameraID: "room2", Driver: config.MovementONVIF, Address: "192.168.1.3", Port: 2020, Operators: []string{"owner"}, InvertPan: true},
	}, map[string]viewer.CameraMover{config.MovementONVIF: mover})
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
	}
	ctx, cancel := context.WithCancel(actor("owner"))
	defer cancel()
	done := make(chan error, 1)
	go func() { done <- service.Move(ctx, "room1", api.MoveLeft) }()
	select {
	case call := <-mover.calls:
		if want := (movementCall{"room1", netip.MustParseAddrPort("192.168.1.2:2020"), api.MoveLeft}); call != want {
			t.Fatalf("selected wrong movement target: %v", call)
		}
	case err := <-done:
		t.Fatalf("first movement did not start: %v", err)
	}
	assertCode(t, service.Move(actor("owner"), "hall", api.MoveUp), cs.CodeConflict)
	if err := service.Move(actor("owner"), "room2", api.MoveRight); err != nil {
		t.Fatal(err)
	}
	if call := <-mover.calls; call != (movementCall{"room2", netip.MustParseAddrPort("192.168.1.3:2020"), api.MoveLeft}) {
		t.Fatalf("selected wrong second camera: %v", call)
	}
	cancel()
	assertCode(t, <-done, cs.CodeCanceled)
}
