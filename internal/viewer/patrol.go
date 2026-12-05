package viewer

import (
	"context"
	"slices"
	"time"

	"github.com/goliatone/go-cam-stream/config"
	"github.com/goliatone/go-cam-stream/data/api"
	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
)

func (s *CameraManagementService) Patrol(ctx context.Context, id cs.CameraID) (api.PatrolStatus, error) {
	var result api.PatrolStatus
	err := s.withControlState(ctx, false, func() error {
		var err error
		result, err = s.patrolStatus(ctx, id)
		return err
	})
	return result, err
}

// patrolStatus reads private state under the management gate.
func (s *CameraManagementService) patrolStatus(ctx context.Context, id cs.CameraID) (api.PatrolStatus, error) {
	v := s.options.Viewer
	target, targetErr := s.viewpointTarget(ctx, id)
	record := s.patrolRecord(id)
	ownsSettings := v.canUpdateCredentials(v.captureCatalog(ctx), id) && s.options.Policy.CanManage(ctx)
	if targetErr != nil && (record == nil || !ownsSettings) {
		return api.PatrolStatus{}, targetErr
	}
	result := api.PatrolStatus{CatalogRevision: v.CatalogRevision(), CanManage: ownsSettings && (record != nil || targetErr == nil && s.canWriteViewpoints(ctx, target))}
	if record == nil {
		return result, nil
	}
	return s.patrolStatusForRecord(ctx, id, record, result), nil
}

// The manager summary and the camera status share a read of the same stored
// plan and step progress. Both callers hold the management gate.
func (s *CameraManagementService) patrolStatusForRecord(ctx context.Context, id cs.CameraID, record *managedPatrol, result api.PatrolStatus) api.PatrolStatus {
	schedule := copyPatrolSchedule(record.Schedule)
	result.Revision, result.Schedule = record.Revision, &schedule
	progress := s.patrolProgressFor(id, record, time.Now())
	result.Reason = progress.reason
	switch {
	case progress.run != nil:
		result.Active, result.Step = true, progress.run.step
		if !progress.run.stepEndsAt.IsZero() {
			deadline := progress.run.stepEndsAt.UTC()
			result.StepEndsAt = &deadline
		}
	case record.InMotion:
		result.Reason = api.PatrolCleanupPending
	case record.Suspended != "":
		result.Reason = record.Suspended
	case record.missingManagedViewpoint(s.viewpointsFor(id)):
		result.Reason = api.PatrolViewpointLost
	default:
		if _, reason := s.patrolTarget(ctx, id, *record); reason != "" {
			result.Reason = reason
		}
	}
	if !suspendsPatrol(result.Reason) && schedule.Enabled && !progress.next.IsZero() {
		next := progress.next
		result.NextRun = &next
	}
	return result
}

func (s *CameraManagementService) SavePatrol(ctx context.Context, id cs.CameraID, request api.SavePatrolRequest) (api.PatrolStatus, error) {
	if err := request.Mutation.Validate(); err != nil {
		return api.PatrolStatus{}, err
	}
	if _, err := parsePatrol(request.Schedule); err != nil {
		return api.PatrolStatus{}, err
	}
	v := s.options.Viewer
	if s.options.Repository == nil || !s.options.Policy.CanManage(ctx) || !v.canUpdateCredentials(v.captureCatalog(ctx), id) {
		return api.PatrolStatus{}, denied()
	}
	fingerprint := viewpointHash(request)
	revision := v.CatalogRevision()
	var result api.PatrolStatus
	var settled bool
	err := s.withControlState(ctx, true, func() error {
		if !v.canUpdateCredentials(v.captureCatalog(ctx), id) {
			return denied()
		}
		old := s.patrolRecord(id)
		if old != nil && old.Operation == request.Mutation {
			if old.Fingerprint != fingerprint {
				return api.ManagementFailure(api.CodeOperationConflict)
			}
			settled = true
			var err error
			result, err = s.patrolStatus(ctx, id)
			return err
		}
		if err := s.checkPatrolAction(revision, old, request.PatrolAction); err != nil {
			return err
		}
		if progress := s.patrol.progress[id]; progress != nil && progress.run != nil {
			return cs.NewError(cs.CodeConflict, nil)
		}
		// A manager can disable an existing schedule even if its original
		// connection or a viewpoint went away. Keep any outstanding Stop.
		if old != nil && !request.Schedule.Enabled && slices.Equal(request.Schedule.Steps, old.Schedule.Steps) {
			next := *old
			next.Revision++
			next.Operation, next.Fingerprint = request.Mutation, fingerprint
			next.Schedule = copyPatrolSchedule(request.Schedule)
			if err := s.storePatrol(ctx, id, next); err != nil {
				return err
			}
			settled = true
			var err error
			result, err = s.patrolStatus(ctx, id)
			return err
		}
		return nil
	})
	if err != nil || settled {
		return result, err
	}
	target, err := s.viewpointTarget(ctx, id)
	if err != nil {
		return api.PatrolStatus{}, err
	}
	if !s.canWriteViewpoints(ctx, target) {
		return api.PatrolStatus{}, denied()
	}

	err = target.run(ctx, s.options.Viewer, func(ctx context.Context) (config.MovementDevice, error) {
		inventory, err := target.inventory(ctx)
		if err != nil {
			return inventory.Device, safeError(err)
		}
		err = s.withControlState(ctx, true, func() error {
			if !s.canWriteViewpoints(ctx, target) {
				return denied()
			}
			old := s.patrolRecord(id)
			if old != nil && old.Operation == request.Mutation {
				if old.Fingerprint != fingerprint {
					return api.ManagementFailure(api.CodeOperationConflict)
				}
				result, err = s.patrolStatus(ctx, id)
				return err
			}
			if err := s.checkPatrolAction(target.revision, old, request.PatrolAction); err != nil {
				return err
			}
			if progress := s.patrol.progress[id]; progress != nil && progress.run != nil {
				return cs.NewError(cs.CodeConflict, nil)
			}
			items := listViewpoints(id, s.viewpointsFor(id), inventory)
			for _, step := range request.Schedule.Steps {
				if !slices.ContainsFunc(items, func(item listedViewpoint) bool { return item.item.ID == step.ViewpointID }) {
					return cs.NewError(cs.CodeNotFound, nil)
				}
			}
			for _, record := range s.durable.Cameras {
				if request.Schedule.Enabled && record.ID != id && record.Patrol != nil &&
					record.Patrol.Key == target.key && record.Patrol.Schedule.Enabled {
					return cs.NewError(cs.CodeConflict, nil)
				}
			}
			patrol := managedPatrol{
				Actor: principal(ctx), Revision: request.ExpectedRevision + 1, Operation: request.Mutation, Fingerprint: fingerprint,
				Schedule: copyPatrolSchedule(request.Schedule), Key: target.key, Device: inventory.Device,
				Endpoint: target.binding.Connection.Endpoint, BindingRevision: target.binding.Revision,
			}
			if err := s.storePatrol(ctx, id, patrol); err != nil {
				return err
			}
			result, err = s.patrolStatus(ctx, id)
			return err
		})
		return inventory.Device, err
	})
	return result, err
}

func (s *CameraManagementService) checkPatrolAction(catalog api.CatalogRevision, record *managedPatrol, action api.PatrolAction) error {
	if action.RuntimeEpoch != s.epoch || action.CatalogRevision != catalog || catalog != s.options.Viewer.CatalogRevision() {
		return api.ManagementFailure(api.CodeCatalogConflict)
	}
	var revision uint64
	if record != nil {
		revision = record.Revision
	}
	if revision != action.ExpectedRevision {
		return api.ManagementFailure(api.CodeRevisionConflict)
	}
	return nil
}

func (s *CameraManagementService) RunPatrol(ctx context.Context, id cs.CameraID, request api.PatrolAction) (api.PatrolStatus, error) {
	return s.patrolAction(ctx, id, request, api.OperationPatrolRun)
}

func (s *CameraManagementService) StopPatrol(ctx context.Context, id cs.CameraID, request api.PatrolAction) (api.PatrolStatus, error) {
	return s.patrolAction(ctx, id, request, api.OperationPatrolStop)
}

func (s *CameraManagementService) patrolAction(ctx context.Context, id cs.CameraID, request api.PatrolAction, kind api.OperationKind) (api.PatrolStatus, error) {
	if _, err := s.viewpointTarget(ctx, id); err != nil {
		return api.PatrolStatus{}, err
	}
	value, err := s.operationAuthorized(ctx, request.Mutation, kind, string(id), request, func() (any, error) {
		var stopped *activePatrol
		err := s.withControlState(ctx, false, func() error {
			target, err := s.viewpointTarget(ctx, id)
			if err != nil {
				return err
			}
			record := s.patrolRecord(id)
			if record == nil {
				return cs.NewError(cs.CodeNotFound, nil)
			}
			if err = s.checkPatrolAction(target.revision, record, request); err != nil {
				return err
			}
			now := time.Now()
			progress := s.patrolProgressFor(id, record, now)
			if kind == api.OperationPatrolRun {
				return s.launchPatrol(id, *record, progress, now)
			}
			stopped = progress.run
			if stopped != nil {
				stopped.lease.cancel(patrolInterrupt(api.PatrolStopped))
			}
			return nil
		})
		if err != nil {
			return nil, err
		}
		if stopped != nil {
			select {
			case <-stopped.done:
			case <-ctx.Done():
				return nil, ctx.Err()
			}
		}
		return s.Patrol(ctx, id)
	})
	if err != nil {
		return api.PatrolStatus{}, err
	}
	return value.(api.PatrolStatus), nil
}
