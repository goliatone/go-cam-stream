package api

import "time"

const (
	SavePatrolCommand = "camera.patrol.save.v1"
	RunPatrolCommand  = "camera.patrol.run.v1"
	StopPatrolCommand = "camera.patrol.stop.v1"

	OperationPatrolRun  OperationKind = "patrol_run"
	OperationPatrolStop OperationKind = "patrol_stop"
)

type PatrolStep struct {
	ViewpointID  string `json:"viewpoint_id"`
	DwellSeconds int    `json:"dwell_seconds"`
}

type PatrolSchedule struct {
	Enabled  bool         `json:"enabled"`
	TimeZone string       `json:"time_zone"`
	StartAt  string       `json:"start_at"` // local HH:MM, daily
	Steps    []PatrolStep `json:"steps"`
}

type PatrolReason string

const (
	PatrolManualOverride PatrolReason = "manual_override"
	PatrolStopped        PatrolReason = "stopped"
	PatrolPrivacy        PatrolReason = "privacy"
	PatrolAccessRevoked  PatrolReason = "access_revoked"
	PatrolBindingChanged PatrolReason = "binding_changed"
	PatrolViewpointLost  PatrolReason = "viewpoint_missing"
	PatrolCleanupPending PatrolReason = "cleanup_incomplete"
	PatrolMoveFailed     PatrolReason = "movement_failed"
	PatrolMissedStep     PatrolReason = "step_missed"
)

type PatrolStatus struct {
	CatalogRevision CatalogRevision `json:"catalog_revision"`
	Revision        uint64          `json:"revision"`
	CanManage       bool            `json:"can_manage"`
	Schedule        *PatrolSchedule `json:"schedule,omitempty"`
	NextRun         *time.Time      `json:"next_run,omitempty"`
	Active          bool            `json:"active"`
	Step            int             `json:"step,omitempty"`         // one-based, last attempted step during a run
	StepEndsAt      *time.Time      `json:"step_ends_at,omitempty"` // set once the current viewpoint is reached
	Reason          PatrolReason    `json:"reason,omitempty"`
}

type PatrolAction struct {
	Mutation
	CatalogRevision  CatalogRevision `json:"catalog_revision"`
	ExpectedRevision uint64          `json:"expected_revision"`
}

type SavePatrolRequest struct {
	PatrolAction
	Schedule PatrolSchedule `json:"schedule"`
}
