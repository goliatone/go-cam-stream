package viewer

import (
	"context"
	"net/netip"
	"slices"
	"time"

	"github.com/goliatone/go-cam-stream/config"
	"github.com/goliatone/go-cam-stream/data/api"
	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
)

// CameraMover implements a bounded camera movement independent of playback.
// Supports is an offline check against the current catalog and configured pin.
type CameraMover interface {
	Supports(cs.Camera, netip.Addr) bool
	Nudge(context.Context, cs.Camera, netip.AddrPort, api.MoveDirection) error
}

type movementTarget struct {
	mover     CameraMover
	address   netip.AddrPort
	operators []string
	invertPan bool
}

type cameraMovement struct {
	targets map[cs.CameraID]movementTarget
	active  map[cs.PhysicalCameraID]bool // guarded by the CameraService mutex
}

// ConfigureMovement installs the start-up movement configuration before serving.
func (s *CameraService) ConfigureMovement(entries []config.CameraMovement, movers map[string]CameraMover) {
	s.movement = cameraMovement{
		targets: make(map[cs.CameraID]movementTarget, len(entries)),
		active:  make(map[cs.PhysicalCameraID]bool),
	}
	for _, entry := range entries {
		addr, err := netip.ParseAddr(entry.Address)
		if err != nil || !addr.IsPrivate() || addr.Zone() != "" || entry.Port == 0 {
			continue
		}
		s.movement.targets[entry.CameraID] = movementTarget{
			mover:     movers[entry.Driver],
			address:   netip.AddrPortFrom(addr.Unmap(), entry.Port),
			operators: slices.Clone(entry.Operators),
			invertPan: entry.InvertPan,
		}
	}
}

func (s *CameraService) movementTarget(ctx context.Context, item config.CatalogCamera) movementTarget {
	target := s.movement.targets[item.Camera.ID]
	login := principal(ctx)
	if target.mover == nil || !slices.Contains(target.operators, login) ||
		!target.mover.Supports(item.Camera, target.address.Addr()) {
		return movementTarget{}
	}
	for _, profile := range item.Streams {
		if s.allowed(ctx, item.Camera.ID, profile.ID, view) {
			return target
		}
	}
	return movementTarget{}
}

func (s *CameraService) Move(ctx context.Context, id cs.CameraID, direction api.MoveDirection) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if !config.ValidID(string(id)) || !direction.Valid() {
		return invalid()
	}
	s.mu.Lock()
	ctx = s.captureCatalog(ctx)
	item := s.snapshot(ctx).cameras[id]
	target := s.movementTarget(ctx, item)
	if target.mover == nil {
		s.mu.Unlock()
		return denied()
	}
	physical := item.Camera.PhysicalID
	if s.updating[id] || s.movement.active[physical] {
		s.mu.Unlock()
		return cs.NewError(cs.CodeConflict, nil)
	}
	s.movement.active[physical] = true
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		delete(s.movement.active, physical)
		s.mu.Unlock()
	}()

	ctx, cancel := context.WithTimeout(ctx, min(s.timeout, 6*time.Second))
	defer cancel()
	if target.invertPan {
		switch direction {
		case api.MoveLeft:
			direction = api.MoveRight
		case api.MoveRight:
			direction = api.MoveLeft
		}
	}
	return safeError(target.mover.Nudge(ctx, item.Camera, target.address, direction))
}
