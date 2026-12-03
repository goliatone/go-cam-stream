package viewer

import (
	"context"

	"github.com/goliatone/go-admin/admin"
	"github.com/goliatone/go-cam-stream/config"
	"github.com/goliatone/go-cam-stream/data/api"
	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
)

type SavePatrol struct {
	Camera  cs.CameraID           `json:"camera_id"`
	Request api.SavePatrolRequest `json:"request"`
}

func (SavePatrol) Type() string { return api.SavePatrolCommand }
func (m SavePatrol) Validate() error {
	if err := validatePatrolCommand(m.Camera, m.Request.PatrolAction); err != nil {
		return err
	}
	_, err := parsePatrol(m.Request.Schedule)
	return err
}

type RunPatrol struct {
	Camera  cs.CameraID      `json:"camera_id"`
	Request api.PatrolAction `json:"request"`
}

func (RunPatrol) Type() string      { return api.RunPatrolCommand }
func (m RunPatrol) Validate() error { return validatePatrolCommand(m.Camera, m.Request) }

type StopPatrol struct {
	Camera  cs.CameraID      `json:"camera_id"`
	Request api.PatrolAction `json:"request"`
}

func (StopPatrol) Type() string      { return api.StopPatrolCommand }
func (m StopPatrol) Validate() error { return validatePatrolCommand(m.Camera, m.Request) }

func validatePatrolCommand(id cs.CameraID, action api.PatrolAction) error {
	if !config.ValidID(string(id)) {
		return invalid()
	}
	return action.Mutation.Validate()
}

func registerPatrolCommands(set *admin.CommandRegistrationSet, service CameraManagement) error {
	if err := registerManagementCommand(set, func(ctx context.Context, m SavePatrol) (api.PatrolStatus, error) {
		return service.SavePatrol(ctx, m.Camera, m.Request)
	}); err != nil {
		return err
	}
	if err := registerManagementCommand(set, func(ctx context.Context, m RunPatrol) (api.PatrolStatus, error) {
		return service.RunPatrol(ctx, m.Camera, m.Request)
	}); err != nil {
		return err
	}
	return registerManagementCommand(set, func(ctx context.Context, m StopPatrol) (api.PatrolStatus, error) {
		return service.StopPatrol(ctx, m.Camera, m.Request)
	})
}
