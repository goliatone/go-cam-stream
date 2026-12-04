package viewer

import (
	"context"

	"github.com/goliatone/go-cam-stream/config"
	"github.com/goliatone/go-cam-stream/data/api"
	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
)

// deviceWork covers admission plus cleanup. A worker returning
// cleanup_incomplete requires separate recovery before privacy can write.
type deviceWork struct {
	device, alternate config.ControlDeviceKey
	allowed           func(*catalogSnapshot) bool
	cancel            context.CancelFunc
	done              chan struct{}
}

// trackDeviceWork is called with the service lock held, after admission.
func (s *CameraService) trackDeviceWork(parent context.Context, key, alternate config.ControlDeviceKey, allowed func(*catalogSnapshot) bool) (context.Context, func()) {
	ctx, cancel := context.WithCancel(parent)
	work := &deviceWork{device: key, alternate: alternate, allowed: allowed, cancel: cancel, done: make(chan struct{})}
	s.activeWork[work] = true
	return ctx, func() {
		cancel()
		s.mu.Lock()
		delete(s.activeWork, work)
		close(work.done)
		s.mu.Unlock()
	}
}

// runDeviceWork scopes camera workers to the same device fence as live view.
// The callback returns after its resources are closed or marks cleanup uncertain.
func (s *CameraService) runDeviceWork(ctx context.Context, ref api.StreamRef, action config.CameraAction, run func(context.Context) error) error {
	login := principal(ctx)
	return s.runAuthorizedDeviceWork(ctx, ref.CameraID, func(state *catalogSnapshot) bool {
		if action == config.ActionReplayMedia || action == config.ActionCaptureClips {
			return s.clipAllowed(state, login, ref, action)
		}
		return state.access[login][scope{ref.CameraID, ref.StreamID}].view && state.cameras[ref.CameraID].Actions.Allows(action, login)
	}, run)
}

func (s *CameraService) runAuthorizedDeviceWork(ctx context.Context, camera cs.CameraID, authorize func(*catalogSnapshot) bool, run func(context.Context) error) error {
	s.mu.Lock()
	state := s.catalogState.Load()
	key := state.deviceKeys[camera]
	allowed := func(state *catalogSnapshot) bool {
		return key != "" && state.deviceKeys[camera] == key && authorize(state)
	}
	if !allowed(state) || s.privacyBlocked[key] {
		s.mu.Unlock()
		return denied()
	}
	if s.controlEdits[key] {
		s.mu.Unlock()
		return cs.NewError(cs.CodeCameraBusy, nil)
	}
	ctx, finish := s.trackDeviceWork(ctx, key, "", allowed)
	s.mu.Unlock()
	defer finish()
	if err := ctx.Err(); err != nil {
		return err
	}
	err := run(ctx)
	if cs.DescribeError(err).Code == cs.CodeCleanupIncomplete {
		s.mu.Lock()
		s.privacyCleanupFailed[key] = true
		s.mu.Unlock()
	}
	return err
}
