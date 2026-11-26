package viewer

import (
	"context"
	"maps"
	"net/netip"
	"time"

	"github.com/goliatone/go-cam-stream/config"
	"github.com/goliatone/go-cam-stream/data/api"
	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
)

// CameraMover implements a bounded camera movement independent of playback.
// Supports is an offline check of the already pinned control connection.
type CameraMover interface {
	Supports(config.MovementConnection) bool
	Nudge(context.Context, config.MovementConnection, api.MoveDirection) error
}

type movementTarget struct {
	mover   CameraMover
	binding config.MovementBinding
}

type cameraMovement struct {
	adapters map[string]CameraMover
	active   map[config.ControlDeviceKey]bool // guarded by the CameraService mutex
}

// Every alias of a single uncertain operation refers to this same obligation.
type motionRecovery struct {
	driver   string
	endpoint netip.AddrPort
	device   config.MovementDevice
}

// RegisterMovementAdapters installs the host's adapters before serving.
func (s *CameraService) RegisterMovementAdapters(movers map[string]CameraMover) {
	s.movement.adapters = maps.Clone(movers)
}

func (s *CameraService) movementTarget(ctx context.Context, item config.CatalogCamera) movementTarget {
	binding := item.Movement
	if binding == nil || (item.ManagedOwner != "" && !s.canUpdateCredentials(ctx, item.Camera.ID)) || s.snapshot(ctx).ambiguousControls[item.Camera.ID] || !item.Actions.Allows(config.ActionMove, principal(ctx)) {
		return movementTarget{}
	}
	mover := s.movement.adapters[binding.Driver]
	if mover == nil || !mover.Supports(binding.Connection) {
		return movementTarget{}
	}
	for _, profile := range item.Streams {
		if s.allowed(ctx, item.Camera.ID, profile.ID, view) {
			return movementTarget{mover: mover, binding: *binding}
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
	ctx = s.captureCatalog(ctx)
	state := s.snapshot(ctx)
	target := s.movementTarget(ctx, state.cameras[id])
	if target.mover == nil {
		return denied()
	}
	err := s.runMotion(ctx, id, state.deviceKeys[id], state.revision, target.mover, target.binding, direction, target.binding.Device)
	if err == nil {
		return nil
	}
	switch api.ManagementPublicError(err).Error.Code {
	case string(api.CodeCatalogConflict), string(api.CodeRevisionConflict):
		return cs.NewError(cs.CodeConflict, nil)
	default:
		return err
	}
}

func (s *CameraService) runMotion(ctx context.Context, id cs.CameraID, device config.ControlDeviceKey, revision api.CatalogRevision, mover CameraMover, binding config.MovementBinding, direction api.MoveDirection, proof config.MovementDevice) error {
	s.mu.Lock()
	state := s.catalogState.Load()
	current := state.deviceKeys[id]
	if revision != state.revision {
		s.mu.Unlock()
		return api.ManagementFailure(api.CodeCatalogConflict)
	}
	if s.privacyBlocked[current] || s.privacyBlocked[device] {
		s.mu.Unlock()
		return denied()
	}
	if s.motionBusy(current) || s.motionBusy(device) {
		s.mu.Unlock()
		return cs.NewError(cs.CodeConflict, nil)
	}
	actor := ctx
	ctx, finish := s.trackDeviceWork(ctx, current, device, func(next *catalogSnapshot) bool {
		if next.deviceKeys[id] != current {
			return false
		}
		actor := context.WithValue(actor, catalogContextKey{s}, next)
		if binding.Revision == "" && s.canUpdateCredentials(actor, id) {
			return true
		}
		return s.movementTarget(actor, next.cameras[id]).mover != nil
	})
	s.movement.active[device], s.movement.active[current] = true, true
	s.mu.Unlock()
	defer finish()
	var result error
	var operated config.MovementDevice
	defer func() {
		s.mu.Lock()
		if cs.DescribeError(result).Code == cs.CodeCleanupIncomplete {
			pending := &motionRecovery{driver: binding.Driver, endpoint: binding.Connection.Endpoint, device: operated}
			s.uncertainMotion[device], s.uncertainMotion[current] = pending, pending
		}
		delete(s.movement.active, device)
		delete(s.movement.active, current)
		s.mu.Unlock()
	}()

	ctx, cancel := context.WithTimeout(ctx, min(s.timeout, 6*time.Second))
	defer cancel()
	if binding.InvertPan {
		switch direction {
		case api.MoveLeft:
			direction = api.MoveRight
		case api.MoveRight:
			direction = api.MoveLeft
		}
	}
	if verifier, ok := mover.(movementVerifier); ok {
		operated, result = verifier.NudgeVerified(ctx, binding.Connection, direction, proof)
		if operated.Identity != "" && !proof.Accepts(operated) {
			s.mu.Lock()
			if binding.Revision != "" {
				s.staleMovement[id] = binding.Revision
			}
			s.mu.Unlock()
			return api.ManagementFailure(api.CodeRevisionConflict)
		}
	} else if proof.Identity != "" {
		return cs.NewError(cs.CodeUnsupported, nil)
	} else {
		result = mover.Nudge(ctx, binding.Connection, direction)
	}
	return safeError(result)
}

func (s *CameraService) motionBusy(key config.ControlDeviceKey) bool {
	return s.controlEdits[key] || s.movement.active[key] || s.uncertainMotion[key] != nil
}

func (s *CameraService) recoverMotion(ctx context.Context, key config.ControlDeviceKey, binding config.MovementBinding, observed config.MovementDevice, verifier movementVerifier) error {
	s.mu.Lock()
	previous := s.uncertainMotion[key]
	if previous == nil {
		s.mu.Unlock()
		return nil
	}
	if previous.driver != binding.Driver || previous.endpoint != binding.Connection.Endpoint || !previous.device.SameTarget(observed) {
		s.mu.Unlock()
		return cs.NewError(cs.CodeCleanupIncomplete, nil)
	}
	for alias, blocked := range s.uncertainMotion {
		if blocked == previous && (s.controlEdits[alias] || s.movement.active[alias]) {
			s.mu.Unlock()
			return cs.NewError(cs.CodeCleanupIncomplete, nil)
		}
	}
	for alias, blocked := range s.uncertainMotion {
		if blocked == previous {
			s.movement.active[alias] = true
		}
	}
	s.mu.Unlock()
	err := verifier.StopMovement(ctx, binding.Connection, previous.device)
	s.mu.Lock()
	defer s.mu.Unlock()
	for alias, blocked := range s.uncertainMotion {
		if blocked == previous {
			delete(s.movement.active, alias)
			if err == nil {
				delete(s.uncertainMotion, alias)
			}
		}
	}
	if err != nil {
		return cs.NewError(cs.CodeCleanupIncomplete, nil)
	}
	return nil
}

func (s *CameraService) beginMovementChange(id cs.CameraID, next config.ControlDeviceKey, revision api.CatalogRevision) (func(), error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	state := s.catalogState.Load()
	if state.revision != revision {
		return nil, api.ManagementFailure(api.CodeCatalogConflict)
	}
	current := state.deviceKeys[id]
	if s.motionBusy(current) || s.motionBusy(next) || s.privacyBlocked[current] || s.privacyBlocked[next] {
		return nil, cs.NewError(cs.CodeCameraBusy, nil)
	}
	s.controlEdits[current], s.controlEdits[next] = true, true
	return func() {
		s.mu.Lock()
		delete(s.controlEdits, current)
		delete(s.controlEdits, next)
		s.mu.Unlock()
	}, nil
}
