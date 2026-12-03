package viewer

import (
	"context"

	"github.com/goliatone/go-cam-stream/config"
	"github.com/goliatone/go-cam-stream/data/api"
	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
)

type patrolLeaseKey struct{}
type patrolInterrupt api.PatrolReason

func (reason patrolInterrupt) Error() string { return string(reason) }

type patrolLease struct {
	cancel context.CancelCauseFunc
	done   chan struct{}
}

// Call under the viewer lock. Reads and preset edits still use the per-move
// slot and can finish during a dwell. A second motion needs the patrol lease.
func (s *CameraService) patrolAllows(ctx context.Context, key config.ControlDeviceKey) bool {
	current := s.movement.patrols[key]
	owned, _ := ctx.Value(patrolLeaseKey{}).(*patrolLease)
	return current == nil || current == owned
}

func (s *CameraService) reservePatrol(ctx context.Context, target viewpointTarget) (*patrolLease, context.Context, func(), error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	allowed := func(state *catalogSnapshot) bool {
		actor := context.WithValue(ctx, catalogContextKey{s}, state)
		binding := s.movementTarget(actor, state.cameras[target.id]).binding
		return state.deviceKeys[target.id] == target.key && binding.Revision == target.binding.Revision
	}
	if !allowed(s.catalogState.Load()) || s.privacyBlocked[target.key] {
		return nil, nil, nil, denied()
	}
	if s.motionBusy(target.key) || s.movement.patrols[target.key] != nil {
		return nil, nil, nil, cs.NewError(cs.CodeConflict, nil)
	}
	parent, cancel := context.WithCancelCause(ctx)
	worker, finish := s.trackDeviceWork(parent, target.key, target.key, allowed)
	lease := &patrolLease{cancel: cancel, done: make(chan struct{})}
	if s.movement.patrols == nil {
		s.movement.patrols = make(map[config.ControlDeviceKey]*patrolLease)
	}
	s.movement.patrols[target.key] = lease
	return lease, context.WithValue(worker, patrolLeaseKey{}, lease), func() {
		cancel(nil)
		s.mu.Lock()
		delete(s.movement.patrols, target.key)
		close(lease.done)
		s.mu.Unlock()
		finish()
	}, nil
}

func (s *CameraService) interruptPatrol(ctx context.Context, key config.ControlDeviceKey, reason api.PatrolReason) error {
	s.mu.Lock()
	lease := s.movement.patrols[key]
	if lease != nil {
		lease.cancel(patrolInterrupt(reason))
	}
	s.mu.Unlock()
	if lease != nil {
		select {
		case <-lease.done:
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	return nil
}
