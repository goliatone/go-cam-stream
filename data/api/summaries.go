package api

import (
	"regexp"
	"time"

	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
)

const CameraSummariesPath = "/api/camera-summaries"

type CameraSourceKind string

const (
	CameraSourceRTSP          CameraSourceKind = "rtsp"
	CameraSourceTapoC260      CameraSourceKind = "tapo_c260"
	CameraSourceCamstreamMac  CameraSourceKind = "camstream_mac"
	CameraSourceConfiguration CameraSourceKind = "configuration"
)

type CameraAddedBy string

const (
	CameraAddedByRequester     CameraAddedBy = "requester"
	CameraAddedByOther         CameraAddedBy = "other"
	CameraAddedByConfiguration CameraAddedBy = "configuration"
)

type CameraAttention string

const (
	CameraAttentionUnavailable    CameraAttention = "source_unavailable"
	CameraAttentionAuthentication CameraAttention = "authentication_failed"
	CameraAttentionRecovery       CameraAttention = "recovery_required"
	CameraAttentionMovement       CameraAttention = "movement_needs_check"
	CameraAttentionPatrol         CameraAttention = "patrol_paused"
)

// CameraSummaryList adds management facts to the visible catalog. It contains
// only requester-relative ownership, with no connection details.
type CameraSummaryList struct {
	CatalogRevision CatalogRevision        `json:"catalog_revision"`
	Cameras         []ManagedCameraSummary `json:"cameras"`
}

type ManagedCameraSummary struct {
	CameraID   cs.CameraID         `json:"camera_id"`
	Source     CameraSourceKind    `json:"source"`
	AddedBy    CameraAddedBy       `json:"added_by"`
	Viewers    int                 `json:"viewers"`
	Movement   *CameraFeatureState `json:"movement"`
	Viewpoints *ViewpointSummary   `json:"viewpoints"`
	Patrol     *PatrolSummary      `json:"patrol"`
	Attention  []CameraAttention   `json:"attention"`
}

type PatrolSummary struct {
	Enabled bool         `json:"enabled"`
	Active  bool         `json:"active"`
	NextRun *time.Time   `json:"next_run,omitempty"`
	Reason  PatrolReason `json:"reason,omitempty"`
}

type ViewpointSummary struct {
	Saved int `json:"saved"`
	// The limit is known when Camstream has an inventory for the device.
	Limit *int `json:"limit"`
}

var summaryCameraID = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$`)

func (list CameraSummaryList) Validate() error {
	if list.CatalogRevision.RuntimeEpoch == "" || list.CatalogRevision.Generation == 0 || list.Cameras == nil {
		return cs.NewError(cs.CodeInvalidArgument, nil)
	}
	seen := make(map[cs.CameraID]bool, len(list.Cameras))
	for _, row := range list.Cameras {
		if seen[row.CameraID] || !row.valid() {
			return cs.NewError(cs.CodeInvalidArgument, nil)
		}
		seen[row.CameraID] = true
	}
	return nil
}

func (row ManagedCameraSummary) valid() bool {
	if !summaryCameraID.MatchString(string(row.CameraID)) || row.Viewers < 0 || row.Attention == nil {
		return false
	}
	switch row.Source {
	case CameraSourceRTSP, CameraSourceTapoC260, CameraSourceCamstreamMac:
		if row.AddedBy != CameraAddedByRequester && row.AddedBy != CameraAddedByOther {
			return false
		}
	case CameraSourceConfiguration:
		if row.AddedBy != CameraAddedByConfiguration {
			return false
		}
	default:
		return false
	}
	if row.Movement != nil {
		switch *row.Movement {
		case FeatureUnconfigured, FeatureNeedsCheck, FeatureVerified, FeatureUnsupported, FeatureTemporarilyUnavailable:
		default:
			return false
		}
	}
	if v := row.Viewpoints; v != nil && (v.Saved < 0 || v.Limit != nil && *v.Limit < v.Saved) {
		return false
	}
	if row.Patrol != nil && !row.Patrol.Enabled && row.Patrol.NextRun != nil {
		return false
	}
	seen := make(map[CameraAttention]bool, len(row.Attention))
	for _, code := range row.Attention {
		switch code {
		case CameraAttentionUnavailable, CameraAttentionAuthentication, CameraAttentionRecovery, CameraAttentionMovement, CameraAttentionPatrol:
			if seen[code] {
				return false
			}
			seen[code] = true
		default:
			return false
		}
	}
	return true
}
