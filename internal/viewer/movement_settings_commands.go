package viewer

import (
	"context"
	"github.com/goliatone/go-admin/admin"
	"github.com/goliatone/go-cam-stream/config"
	"github.com/goliatone/go-cam-stream/data/api"
	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
)

type CreateMovementDraft struct {
	CameraID cs.CameraID                    `json:"camera_id"`
	Request  api.CreateMovementDraftRequest `json:"request"`
}

func (CreateMovementDraft) Type() string       { return api.CreateMovementDraftCommand }
func (CreateMovementDraft) String() string     { return "[movement settings command redacted]" }
func (m CreateMovementDraft) GoString() string { return m.String() }
func (m CreateMovementDraft) Validate() error {
	if !config.ValidID(string(m.CameraID)) {
		return invalid()
	}
	return m.Request.Mutation.Validate()
}

type CheckMovementDraft struct {
	CameraID cs.CameraID             `json:"camera_id"`
	DraftID  string                  `json:"draft_id"`
	Request  api.MovementDraftAction `json:"request"`
}

func (CheckMovementDraft) Type() string       { return api.CheckMovementDraftCommand }
func (CheckMovementDraft) String() string     { return "[movement settings command redacted]" }
func (m CheckMovementDraft) GoString() string { return m.String() }
func (m CheckMovementDraft) Validate() error {
	if !config.ValidID(string(m.CameraID)) || !config.ValidID(m.DraftID) {
		return invalid()
	}
	return m.Request.Mutation.Validate()
}

type TestMovementDraft struct {
	CameraID cs.CameraID                  `json:"camera_id"`
	DraftID  string                       `json:"draft_id"`
	Request  api.TestMovementDraftRequest `json:"request"`
}

func (TestMovementDraft) Type() string       { return api.TestMovementDraftCommand }
func (TestMovementDraft) String() string     { return "[movement settings command redacted]" }
func (m TestMovementDraft) GoString() string { return m.String() }
func (m TestMovementDraft) Validate() error {
	if !config.ValidID(string(m.CameraID)) || !config.ValidID(m.DraftID) {
		return invalid()
	}
	return m.Request.Mutation.Validate()
}

type SaveMovementDraft struct {
	CameraID cs.CameraID                  `json:"camera_id"`
	DraftID  string                       `json:"draft_id"`
	Request  api.SaveMovementDraftRequest `json:"request"`
}

func (SaveMovementDraft) Type() string       { return api.SaveMovementDraftCommand }
func (SaveMovementDraft) String() string     { return "[movement settings command redacted]" }
func (m SaveMovementDraft) GoString() string { return m.String() }
func (m SaveMovementDraft) Validate() error {
	if !config.ValidID(string(m.CameraID)) || !config.ValidID(m.DraftID) {
		return invalid()
	}
	return m.Request.Mutation.Validate()
}

type CancelMovementDraft struct {
	CameraID cs.CameraID  `json:"camera_id"`
	DraftID  string       `json:"draft_id"`
	Request  api.Mutation `json:"request"`
}

func (CancelMovementDraft) Type() string       { return api.CancelMovementDraftCommand }
func (CancelMovementDraft) String() string     { return "[movement settings command redacted]" }
func (m CancelMovementDraft) GoString() string { return m.String() }
func (m CancelMovementDraft) Validate() error {
	if !config.ValidID(string(m.CameraID)) || !config.ValidID(m.DraftID) {
		return invalid()
	}
	return m.Request.Validate()
}

func registerMovementSettings(set *admin.CommandRegistrationSet, service CameraManagement) error {
	if err := registerManagementCommand(set, func(ctx context.Context, m CreateMovementDraft) (api.MovementDraft, error) {
		return service.CreateMovementDraft(ctx, m.CameraID, m.Request)
	}); err != nil {
		return err
	}
	if err := registerManagementCommand(set, func(ctx context.Context, m CheckMovementDraft) (api.MovementDraft, error) {
		return service.CheckMovementDraft(ctx, m.CameraID, m.DraftID, m.Request)
	}); err != nil {
		return err
	}
	if err := registerManagementCommand(set, func(ctx context.Context, m TestMovementDraft) (api.MovementDraft, error) {
		return service.TestMovementDraft(ctx, m.CameraID, m.DraftID, m.Request)
	}); err != nil {
		return err
	}
	if err := registerManagementCommand(set, func(ctx context.Context, m SaveMovementDraft) (api.CameraChange, error) {
		return service.SaveMovementDraft(ctx, m.CameraID, m.DraftID, m.Request)
	}); err != nil {
		return err
	}
	if err := registerManagementCommand(set, func(ctx context.Context, m CancelMovementDraft) (api.MovementDraft, error) {
		return service.CancelMovementDraft(ctx, m.CameraID, m.DraftID, m.Request)
	}); err != nil {
		return err
	}
	return nil
}
