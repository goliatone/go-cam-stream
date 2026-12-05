package viewer

import (
	"context"
	"errors"
	"sync"
	"time"

	"github.com/goliatone/go-cam-stream/data/api"
	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
)

// The management gate owns the loop lifetime, progress and durable records.
// Only a per-device lease remains held while working with a camera.
type patrolRuntime struct {
	ctx      context.Context
	done     chan struct{}
	progress map[cs.CameraID]*patrolProgress
	workers  sync.WaitGroup
}

func (s *CameraManagementService) startPatrolLoop(ctx context.Context) {
	s.patrol.ctx = ctx
	s.patrol.done = make(chan struct{})
	now := time.Now()
	for _, item := range s.durable.Cameras {
		if item.Patrol != nil {
			delete(s.patrol.progress, item.ID)
			s.patrolProgressFor(item.ID, item.Patrol, now)
		}
	}
	go func() {
		defer close(s.patrol.done)
		ticker := time.NewTicker(time.Second)
		defer ticker.Stop()
		for ctx.Err() == nil {
			select {
			case <-ctx.Done():
			case now = <-ticker.C:
				s.dispatchPatrols(ctx, now)
			}
		}
		// Serialize the barrier with manual launches before waiting for workers.
		_ = s.acquire(context.Background())
		s.release()
		s.patrol.workers.Wait()
	}()
}

func (s *CameraManagementService) patrolProgressFor(id cs.CameraID, record *managedPatrol, now time.Time) *patrolProgress {
	if progress := s.patrol.progress[id]; progress != nil && progress.revision == record.Revision {
		if progress.run != nil {
			select {
			case <-progress.run.done:
				progress.run = nil
				progress.reason = api.PatrolCleanupPending
			default:
			}
		}
		return progress
	}
	if s.patrol.progress == nil {
		s.patrol.progress = make(map[cs.CameraID]*patrolProgress)
	}
	clock, err := parsePatrol(record.Schedule)
	progress := &patrolProgress{revision: record.Revision, clock: clock}
	if err == nil && record.Schedule.Enabled {
		progress.next = clock.next(now)
	}
	s.patrol.progress[id] = progress
	return progress
}

func (s *CameraManagementService) dispatchPatrols(ctx context.Context, tick time.Time) {
	if s.acquire(ctx) != nil {
		return
	}
	defer s.release()
	if s.stopped.Load() || ctx.Err() != nil || s.pendingSave != nil {
		return
	}
	for id, progress := range s.patrol.progress {
		if progress.run == nil && s.patrolRecord(id) == nil {
			delete(s.patrol.progress, id)
		}
	}
	now := time.Now()
	for _, item := range s.durable.Cameras {
		record := item.Patrol
		if record == nil || !record.Schedule.Enabled || record.Suspended != "" || record.InMotion {
			continue
		}
		progress := s.patrolProgressFor(item.ID, record, now)
		if progress.run == nil && !suspendsPatrol(progress.reason) {
			_, reason := s.patrolTarget(ctx, item.ID, *record)
			if reason == "" && record.missingManagedViewpoint(item.Viewpoints) {
				reason = api.PatrolViewpointLost
			}
			if reason != "" {
				progress.reason = reason
				failed := *record
				failed.Suspended = reason
				_ = s.storePatrol(ctx, item.ID, failed)
				if s.pendingSave != nil {
					return
				}
			}
		}
		due := progress.next
		if due.IsZero() || due.After(tick) {
			continue
		}
		progress.next = progress.clock.next(now)
		if progress.run != nil || suspendsPatrol(progress.reason) {
			continue
		}
		if now.Sub(due) > patrolLateness {
			progress.reason = api.PatrolMissedStep
			continue
		}
		if err := s.launchPatrol(item.ID, *record, progress, due); err != nil {
			progress.reason = api.PatrolMissedStep
		}
	}
}

func (s *CameraManagementService) patrolTarget(ctx context.Context, id cs.CameraID, record managedPatrol) (viewpointTarget, api.PatrolReason) {
	v := s.options.Viewer
	ctx = WithPrincipal(ctx, record.Actor)
	target, err := s.viewpointTarget(ctx, id)
	v.mu.Lock()
	privacy := v.privacyBlocked[record.Key]
	uncertain := v.uncertainMotion[record.Key] != nil
	stale := v.staleMovement[id] == record.BindingRevision
	v.mu.Unlock()
	switch {
	case uncertain:
		return target, api.PatrolCleanupPending
	case privacy:
		return target, api.PatrolPrivacy
	case err != nil:
		return target, api.PatrolAccessRevoked
	case stale || !record.matches(target):
		return target, api.PatrolBindingChanged
	default:
		return target, ""
	}
}

// launchPatrol is shared by the scheduler and the explicit run command.
// The caller holds the management gate only through admission.
func (s *CameraManagementService) launchPatrol(id cs.CameraID, record managedPatrol, progress *patrolProgress, due time.Time) error {
	if s.patrol.ctx == nil || s.patrol.ctx.Err() != nil || s.stopped.Load() {
		return cs.NewError(cs.CodeServerUnavailable, nil)
	}
	if record.InMotion || record.Suspended != "" || suspendsPatrol(progress.reason) || progress.run != nil || s.pendingSave != nil {
		return cs.NewError(cs.CodeConflict, nil)
	}
	if record.missingManagedViewpoint(s.viewpointsFor(id)) {
		return cs.NewError(cs.CodeNotFound, nil)
	}
	target, reason := s.patrolTarget(s.patrol.ctx, id, record)
	if reason != "" {
		return cs.NewError(cs.CodeConflict, nil)
	}
	lease, ctx, release, err := s.options.Viewer.reservePatrol(WithPrincipal(s.patrol.ctx, record.Actor), target)
	if err != nil {
		return err
	}
	run := &activePatrol{lease: lease, done: make(chan struct{})}
	progress.run, progress.reason = run, ""
	s.patrol.workers.Go(func() {
		result := s.executePatrol(ctx, id, record, run, due)
		// Once the adapter has returned, manual and privacy work can proceed.
		// Keep the service run visible until its durable result has settled.
		release()
		s.settlePatrol(ctx, id, record, run, result)
	})
	return nil
}

func (s *CameraManagementService) executePatrol(ctx context.Context, id cs.CameraID, record managedPatrol, run *activePatrol, due time.Time) api.PatrolReason {
	var missed bool
	for index, step := range record.Schedule.Steps {
		if !waitPatrol(ctx, due) {
			return s.patrolFailure(ctx, id, record, ctx.Err())
		}
		dwell := time.Duration(step.DwellSeconds) * time.Second
		if time.Since(due) > patrolLateness {
			missed = true
			due = due.Add(dwell)
			continue
		}
		target, reason := s.patrolTarget(ctx, id, record)
		if reason != "" {
			return reason
		}
		var attempted bool
		_, err := s.recallVerifiedViewpoint(ctx, target, step.ViewpointID, func(stepCtx context.Context) error {
			return s.withControlState(stepCtx, true, func() error {
				now, reason := s.patrolTarget(stepCtx, id, record)
				if reason != "" || now.binding.Revision != target.binding.Revision {
					return api.ManagementFailure(api.CodeRevisionConflict)
				}
				if err := stepCtx.Err(); err != nil {
					return err
				}
				if time.Since(due) > patrolLateness {
					return patrolInterrupt(api.PatrolMissedStep)
				}
				run.step = index + 1
				run.stepEndsAt = time.Time{}
				next := record
				next.InMotion = true
				err := s.storePatrol(stepCtx, id, next)
				attempted = err == nil
				if err == nil && time.Since(due) > patrolLateness {
					return patrolInterrupt(api.PatrolMissedStep)
				}
				return err
			})
		})
		if errors.Is(err, patrolInterrupt(api.PatrolMissedStep)) || !attempted && cs.DescribeError(err).Code == cs.CodeConflict {
			if attempted {
				if err := s.withControlState(ctx, true, func() error { return s.storePatrol(ctx, id, record) }); err != nil {
					return s.patrolFailure(ctx, id, record, err)
				}
			}
			missed = true
			due = due.Add(dwell)
			continue
		}
		if err != nil {
			return s.patrolFailure(ctx, id, record, err)
		}
		if err = s.withControlState(ctx, true, func() error {
			if err := s.storePatrol(ctx, id, record); err != nil {
				return err
			}
			due = time.Now().Add(dwell)
			run.stepEndsAt = due
			return nil
		}); err != nil {
			return s.patrolFailure(ctx, id, record, err)
		}
	}
	if !waitPatrol(ctx, due) {
		return s.patrolFailure(ctx, id, record, ctx.Err())
	}
	if missed {
		return api.PatrolMissedStep
	}
	return ""
}

func waitPatrol(ctx context.Context, due time.Time) bool {
	timer := time.NewTimer(time.Until(due))
	defer timer.Stop()
	select {
	case <-timer.C:
		return ctx.Err() == nil
	case <-ctx.Done():
		return false
	}
}

func (s *CameraManagementService) patrolFailure(ctx context.Context, id cs.CameraID, record managedPatrol, err error) api.PatrolReason {
	if cs.DescribeError(err).Code == cs.CodeCleanupIncomplete {
		return api.PatrolCleanupPending
	}
	if _, reason := s.patrolTarget(ctx, id, record); reason != "" {
		return reason
	}
	if reason, ok := context.Cause(ctx).(patrolInterrupt); ok {
		return api.PatrolReason(reason)
	}
	if ctx.Err() != nil && s.patrol.ctx.Err() != nil {
		return "" // orderly shutdown resumes future occurrences only
	}
	if cs.DescribeError(err).Code == cs.CodeNotFound {
		return api.PatrolViewpointLost
	}
	if cs.DescribeError(err).Code == cs.CodeUnsupported {
		return api.PatrolBindingChanged
	}
	return api.PatrolMoveFailed
}

func (s *CameraManagementService) settlePatrol(ctx context.Context, id cs.CameraID, record managedPatrol, run *activePatrol, reason api.PatrolReason) {
	defer close(run.done)
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), s.options.CleanupTimeout)
	defer cancel()
	if s.acquire(ctx) != nil {
		return
	}
	defer s.release()
	progress := s.patrol.progress[id]
	progress.run, progress.reason = nil, reason
	if s.recoverSave(ctx) != nil {
		progress.reason = api.PatrolCleanupPending
		return
	}
	current := s.patrolRecord(id)
	if current == nil || current.Revision != record.Revision {
		return
	}
	next := *current
	next.InMotion = reason == api.PatrolCleanupPending && current.InMotion
	if suspendsPatrol(reason) {
		next.Suspended = reason
	}
	if next.InMotion != current.InMotion || next.Suspended != current.Suspended {
		if err := s.storePatrol(ctx, id, next); err != nil {
			progress.reason = api.PatrolCleanupPending
		}
	}
}
