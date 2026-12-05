package viewer

import (
	"context"

	"github.com/goliatone/go-cam-stream/config"
	"github.com/goliatone/go-cam-stream/data/api"
	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
)

// CameraSummaries reads the same catalog projection as List, then uses only
// stored state and existing playback observations for the management columns.
func (s *CameraManagementService) CameraSummaries(ctx context.Context) (api.CameraSummaryList, error) {
	if err := s.options.Policy.Require(ctx); err != nil {
		return api.CameraSummaryList{}, err
	}
	if err := s.acquire(ctx); err != nil {
		return api.CameraSummaryList{}, err
	}
	defer s.release()

	viewer := s.options.Viewer
	ctx = viewer.captureCatalog(ctx)
	snapshot := viewer.snapshot(ctx)
	result := api.CameraSummaryList{CatalogRevision: snapshot.revision, Cameras: []api.ManagedCameraSummary{}}
	records := make(map[cs.CameraID]ManagedRecord, len(s.durable.Cameras))
	for _, record := range s.durable.Cameras {
		records[record.ID] = record
	}
	for _, id := range snapshot.order {
		camera, visible := viewer.summary(ctx, id)
		if !visible {
			continue
		}
		item := snapshot.cameras[id]
		record := records[id]
		row := api.ManagedCameraSummary{
			CameraID: id, Source: api.CameraSourceConfiguration, AddedBy: api.CameraAddedByConfiguration,
			Viewers: len(s.options.Core.ActiveCameraSessions(id)), Attention: []api.CameraAttention{},
		}
		if item.ManagedOwner != "" {
			row.Source = record.Source
			if row.Source == "" {
				row.Source = api.CameraSourceRTSP
			}
			row.AddedBy = api.CameraAddedByOther
			if item.ManagedOwner == principal(ctx) {
				row.AddedBy = api.CameraAddedByRequester
			}
		}
		row.Attention = s.sourceAttention(ctx, item, camera, row.Attention)
		row.Movement = viewer.summaryMovement(snapshot, item, record)
		if row.Movement != nil && *row.Movement == api.FeatureNeedsCheck {
			row.Attention = append(row.Attention, api.CameraAttentionMovement)
		}
		if record.Patrol != nil {
			status := s.patrolStatusForRecord(ctx, id, record.Patrol, api.PatrolStatus{})
			row.Patrol = &api.PatrolSummary{Enabled: status.Schedule.Enabled, Active: status.Active, Reason: status.Reason, NextRun: status.NextRun}
			if !status.Active && suspendsPatrol(status.Reason) {
				row.Attention = append(row.Attention, api.CameraAttentionPatrol)
			}
		} else if item.Movement != nil && item.ManagedOwner != "" {
			row.Patrol = &api.PatrolSummary{}
		}
		if known, ok := s.knownViewpoints(snapshot.revision, id); ok {
			row.Viewpoints = &known
		} else if record.Viewpoints != nil {
			scope := ""
			if item.Movement != nil {
				scope = viewpointScope(item.Movement.Device)
			}
			row.Viewpoints = &api.ViewpointSummary{}
			for _, point := range record.Viewpoints.Items {
				if scope != "" && point.Scope == scope {
					row.Viewpoints.Saved++
				}
			}
		}
		result.Cameras = append(result.Cameras, row)
	}
	return result, nil
}

func (s *CameraManagementService) sourceAttention(ctx context.Context, item config.CatalogCamera, camera api.CameraSummary, attention []api.CameraAttention) []api.CameraAttention {
	var reconnect, signIn bool
	for _, stream := range camera.Streams {
		reconnect = reconnect || stream.RecoveryRequired
		state, err := s.options.Core.StreamSnapshot(ctx, item.Camera, stream.ID)
		status := publicStatus(stream.ID, state, err)
		signIn = signIn || status.Error != nil && status.Error.Code == cs.CodeAuthenticationFailed
	}
	switch {
	case signIn:
		return append(attention, api.CameraAttentionAuthentication)
	case reconnect:
		return append(attention, api.CameraAttentionRecovery)
	case camera.Availability == cs.StateOffline || camera.Availability == cs.StateFailed:
		return append(attention, api.CameraAttentionUnavailable)
	default:
		return attention
	}
}

func (s *CameraService) summaryMovement(snapshot *catalogSnapshot, item config.CatalogCamera, record ManagedRecord) *api.CameraFeatureState {
	if item.Movement == nil && record.Movement == nil && item.ManagedOwner == "" {
		return nil
	}
	state := api.FeatureUnconfigured
	id := item.Camera.ID
	s.mu.Lock()
	defer s.mu.Unlock()
	switch {
	case s.uncertainMotion[snapshot.deviceKeys[id]] != nil:
		state = api.FeatureTemporarilyUnavailable
	case record.Movement != nil && record.Movement.NeedsCheck:
		state = api.FeatureNeedsCheck
	case item.Movement != nil:
		state = api.FeatureVerified
		if snapshot.ambiguousControls[id] || item.Movement.Revision != "" && s.staleMovement[id] == item.Movement.Revision {
			state = api.FeatureNeedsCheck
		}
	}
	return &state
}

func (s *CameraManagementService) rememberViewpoints(id cs.CameraID, list api.ViewpointList) {
	s.viewpointSummaryMu.Lock()
	defer s.viewpointSummaryMu.Unlock()
	if list.CatalogRevision != s.options.Viewer.CatalogRevision() {
		return
	}
	if s.viewpointSummaryRevision != list.CatalogRevision {
		s.viewpointSummaries = make(map[cs.CameraID]api.ViewpointSummary)
		s.viewpointSummaryRevision = list.CatalogRevision
	}
	limit := list.Capacity
	s.viewpointSummaries[id] = api.ViewpointSummary{Saved: len(list.Viewpoints), Limit: &limit}
}

func (s *CameraManagementService) knownViewpoints(revision api.CatalogRevision, id cs.CameraID) (api.ViewpointSummary, bool) {
	s.viewpointSummaryMu.Lock()
	defer s.viewpointSummaryMu.Unlock()
	if revision != s.viewpointSummaryRevision {
		return api.ViewpointSummary{}, false
	}
	summary, ok := s.viewpointSummaries[id]
	return summary, ok
}
