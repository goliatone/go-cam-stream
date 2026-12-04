package viewer

import (
	"context"
	"sync"

	"github.com/goliatone/go-cam-stream/config"
	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
)

// A verified driver is bound to its control connection before entering this
// service. Reading device privacy must work while the media source is down.
type PrivacyDriver interface {
	WritePrivacy(context.Context, bool) (config.PrivacyPhase, error)
	ReadPrivacy(context.Context) (config.PrivacyPhase, error)
}

// restorePrivacyFence runs before admitting work on a newly loaded catalog.
func (s *CameraService) restorePrivacyFence(snapshot *catalogSnapshot) {
	for id, item := range snapshot.cameras {
		if item.Privacy.Valid() {
			s.privacyBlocked[snapshot.deviceKeys[id]] = true
		}
	}
}

// resolveDevicePrivacy performs a write followed by readback when desired is
// set, or a read-only recovery otherwise. The host supplies the durable phase
// writer for the same verified binding and operation.
func (s *CameraService) resolveDevicePrivacy(ctx context.Context, id cs.CameraID, desired *bool, driver PrivacyDriver, persist func(context.Context, config.PrivacyPhase) error) error {
	ctx, cancel := context.WithTimeout(ctx, s.timeout)
	defer cancel()
	if err := ctx.Err(); err != nil {
		return err
	}
	key, work, err := s.fenceDevicePrivacy(ctx, id)
	if err != nil {
		return err
	}
	defer func() {
		s.mu.Lock()
		delete(s.privacyChanging, key)
		s.mu.Unlock()
	}()
	// Local cleanup owns its deadline. A stalled worker, persistence error or
	// disconnected caller must not keep a known live source open.
	cleanup, finishCleanup := context.WithTimeout(context.WithoutCancel(ctx), s.timeout)
	defer finishCleanup()
	drained := make(chan error, 1)
	go func() { drained <- s.drainPrivateDevice(cleanup, key, work) }()
	if desired != nil {
		err = persist(ctx, config.PrivacyPending)
	}
	drainErr := <-drained
	if err != nil {
		return err
	}
	if drainErr != nil {
		return drainErr
	}
	if err = ctx.Err(); err != nil {
		return err
	}
	if !s.ownsPrivacy(s.captureCatalog(ctx), id, key) {
		return denied()
	}
	var phase config.PrivacyPhase
	var readErr error
	if desired != nil {
		phase, readErr = driver.WritePrivacy(ctx, *desired)
	} else {
		phase, readErr = driver.ReadPrivacy(ctx)
	}
	if readErr != nil || phase != config.PrivacyOn && phase != config.PrivacyOff {
		phase = config.PrivacyUnknown
	}
	if err = persist(ctx, phase); err != nil {
		return err
	}
	if phase == config.PrivacyUnknown {
		return cs.NewError(cs.CodeCameraUnreachable, nil)
	}
	if phase == config.PrivacyOff {
		s.mu.Lock()
		defer s.mu.Unlock()
		if ctx.Err() != nil || !s.ownsPrivacy(s.captureCatalog(ctx), id, key) {
			return denied()
		}
		delete(s.privacyBlocked, key)
	}
	if desired != nil && *desired != (phase == config.PrivacyOn) {
		return cs.NewError(cs.CodeConflict, nil)
	}
	return nil
}

func (s *CameraService) ownsPrivacy(ctx context.Context, id cs.CameraID, key config.ControlDeviceKey) bool {
	state := s.snapshot(ctx)
	if s.privacy != nil && s.privacy.entries[id] != nil {
		current, _ := s.privacy.target(state, s.privacy.entries[id])
		return key != "" && key == current && s.privacy.authorized(state, id, principal(ctx))
	}
	return key != "" && state.deviceKeys[id] == key &&
		!state.ambiguousControls[id] && state.cameras[id].Privacy.Valid() && s.canUpdateCredentials(ctx, id)
}

func (s *CameraService) fenceDevicePrivacy(ctx context.Context, id cs.CameraID) (config.ControlDeviceKey, []*deviceWork, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	ctx = s.captureCatalog(ctx)
	key := s.snapshot(ctx).deviceKeys[id]
	if !s.ownsPrivacy(ctx, id, key) {
		return "", nil, denied()
	}
	if s.privacyChanging[key] || s.controlEdits[key] {
		return "", nil, cs.NewError(cs.CodeCameraBusy, nil)
	}
	return key, s.fencePrivacyLocked(key), nil
}

func (s *CameraService) fencePrivacyLocked(key config.ControlDeviceKey) []*deviceWork {
	s.privacyBlocked[key], s.privacyChanging[key] = true, true
	var work []*deviceWork
	for running := range s.activeWork {
		if running.device == key || running.alternate == key {
			running.cancel()
			work = append(work, running)
		}
	}
	return work
}

func (s *CameraService) drainPrivateDevice(ctx context.Context, key config.ControlDeviceKey, work []*deviceWork) error {
	state := s.catalogState.Load()
	sources := make(map[cs.SourceKey]bool)
	for id, device := range state.deviceKeys {
		if device == key {
			for _, source := range state.cameras[id].Sources {
				sources[source] = true
			}
		}
	}
	// The fence canceled pending admissions before this reset. The core
	// checks cancellation when it reserves a source under its own lock.
	var cleanup sync.WaitGroup
	failures := make(chan error, len(sources)+1)
	for source := range sources {
		cleanup.Go(func() {
			if _, err := s.core.ResetSource(ctx, source); err != nil && cs.DescribeError(err).Code != cs.CodeNotFound {
				failures <- cs.NewError(cs.CodeCleanupIncomplete, safeError(err))
			}
		})
	}
	if err := s.waitPrivateWorkers(ctx, key, work); err != nil {
		failures <- err
	}
	cleanup.Wait()
	close(failures)
	return <-failures
}

func (s *CameraService) waitPrivateWorkers(ctx context.Context, key config.ControlDeviceKey, work []*deviceWork) error {
	for _, running := range work {
		select {
		case <-running.done:
		case <-ctx.Done():
			return cs.NewError(cs.CodeCleanupIncomplete, ctx.Err())
		}
	}
	s.mu.Lock()
	uncertain := s.privacyCleanupFailed[key] || s.motionBusy(key)
	s.mu.Unlock()
	if uncertain {
		return cs.NewError(cs.CodeCleanupIncomplete, nil)
	}
	return nil
}
