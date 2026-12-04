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
	patrols  map[config.ControlDeviceKey]*patrolLease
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
	if err := s.interruptPatrol(ctx, state.deviceKeys[id], api.PatrolManualOverride); err != nil {
		return err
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
	if binding.InvertPan {
		switch direction {
		case api.MoveLeft:
			direction = api.MoveRight
		case api.MoveRight:
			direction = api.MoveLeft
		}
	}
	return s.runControl(ctx, id, device, revision, binding, proof, true, func(ctx context.Context) (config.MovementDevice, error) {
		if verifier, ok := mover.(movementVerifier); ok {
			operated, err := verifier.NudgeVerified(ctx, binding.Connection, direction, proof)
			return operated, safeError(err)
		}
		if proof.Identity != "" {
			return config.MovementDevice{}, cs.NewError(cs.CodeUnsupported, nil)
		}
		return config.MovementDevice{}, safeError(mover.Nudge(ctx, binding.Connection, direction))
	})
}

// runControl owns the physical motion slot through the adapter's Stop and
// observes the same fences for nudges and any other operation on that slot.
func (s *CameraService) runControl(ctx context.Context, id cs.CameraID, device config.ControlDeviceKey, revision api.CatalogRevision, binding config.MovementBinding, proof config.MovementDevice, moves bool, run func(context.Context) (config.MovementDevice, error)) error {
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
	if s.motionBusy(current) || s.motionBusy(device) || moves && (!s.patrolAllows(ctx, current) || !s.patrolAllows(ctx, device)) {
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
	if err := ctx.Err(); err != nil {
		return err
	}
	operated, result = run(ctx)
	if operated.Identity != "" && !proof.Accepts(operated) {
		s.mu.Lock()
		if binding.Revision != "" {
			s.staleMovement[id] = binding.Revision
		}
		s.mu.Unlock()
		return api.ManagementFailure(api.CodeRevisionConflict)
	}
	return result
}

func (s *CameraService) motionBusy(key config.ControlDeviceKey) bool {
	return s.deviceWorkInFlight(key) || s.uncertainMotion[key] != nil
}

func (s *CameraService) deviceWorkInFlight(key config.ControlDeviceKey) bool {
	return s.controlEdits[key] || s.movement.active[key] || (s.talk != nil && s.talk.busy[key])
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
		if blocked == previous && s.deviceWorkInFlight(alias) {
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
