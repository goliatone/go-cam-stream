package viewer

import (
	"context"

	"github.com/goliatone/go-admin/admin"
	"github.com/goliatone/go-cam-stream/config"
	"github.com/goliatone/go-cam-stream/data/api"
	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
)

type SaveViewpoint struct {
	Camera  cs.CameraID              `json:"camera_id"`
	Request api.SaveViewpointRequest `json:"request"`
}

func (SaveViewpoint) Type() string       { return api.SaveViewpointCommand }
func (SaveViewpoint) String() string     { return "[save viewpoint command]" }
func (m SaveViewpoint) GoString() string { return m.String() }
func (m SaveViewpoint) Validate() error {
	if !config.ValidID(string(m.Camera)) || !api.ValidViewpointName(m.Request.Name) {
		return invalid()
	}
	return m.Request.Mutation.Validate()
}

type RecallViewpoint struct {
	Camera    cs.CameraID         `json:"camera_id"`
	Viewpoint string              `json:"viewpoint_id"`
	Request   api.ViewpointAction `json:"request"`
}

func (RecallViewpoint) Type() string { return api.RecallViewpointCommand }
func (m RecallViewpoint) Validate() error {
	if !config.ValidID(string(m.Camera)) || !config.ValidID(m.Viewpoint) {
		return invalid()
	}
	return m.Request.Mutation.Validate()
}

type RemoveViewpoint struct {
	Camera    cs.CameraID           `json:"camera_id"`
	Viewpoint string                `json:"viewpoint_id"`
	Request   api.ViewpointMutation `json:"request"`
}

func (RemoveViewpoint) Type() string { return api.RemoveViewpointCommand }
func (m RemoveViewpoint) Validate() error {
	if !config.ValidID(string(m.Camera)) || !config.ValidID(m.Viewpoint) {
		return invalid()
	}
	return m.Request.Mutation.Validate()
}

type ResolveViewpoint struct {
	Camera    cs.CameraID  `json:"camera_id"`
	Operation api.Mutation `json:"operation"`
}

func (ResolveViewpoint) Type() string { return api.ResolveViewpointCommand }
func (m ResolveViewpoint) Validate() error {
	if !config.ValidID(string(m.Camera)) {
		return invalid()
	}
	return m.Operation.Validate()
}

func registerViewpointCommands(set *admin.CommandRegistrationSet, service CameraManagement) error {
	if err := registerManagementCommand(set, func(ctx context.Context, m SaveViewpoint) (api.ViewpointChange, error) {
		return service.SaveViewpoint(ctx, m.Camera, m.Request)
	}); err != nil {
		return err
	}
	if err := registerManagementCommand(set, func(ctx context.Context, m RecallViewpoint) (api.Viewpoint, error) {
		return service.RecallViewpoint(ctx, m.Camera, m.Viewpoint, m.Request)
	}); err != nil {
		return err
	}
	if err := registerManagementCommand(set, func(ctx context.Context, m RemoveViewpoint) (api.ViewpointChange, error) {
		return service.RemoveViewpoint(ctx, m.Camera, m.Viewpoint, m.Request)
	}); err != nil {
		return err
	}
	return registerManagementCommand(set, func(ctx context.Context, m ResolveViewpoint) (api.ViewpointChange, error) {
		return service.ResolveViewpoint(ctx, m.Camera, m.Operation)
	})
}
