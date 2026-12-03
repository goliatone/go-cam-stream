package viewer

import (
	"context"

	"github.com/goliatone/go-admin/admin"
	"github.com/goliatone/go-cam-stream/config"
	"github.com/goliatone/go-cam-stream/data/api"
	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
)

type StartClip struct {
	Camera  cs.CameraID          `json:"camera_id"`
	Stream  cs.StreamID          `json:"stream_id"`
	Request api.StartClipRequest `json:"request"`
}

func (StartClip) Type() string { return api.StartClipCommand }
func (m StartClip) Validate() error {
	if !config.ValidID(string(m.Camera)) || !config.ValidID(string(m.Stream)) || m.Request.Seconds < 1 || m.Request.Seconds > api.MaxClipSeconds {
		return invalid()
	}
	return m.Request.Validate()
}

type StopClip struct {
	Camera  cs.CameraID `json:"camera_id"`
	Capture string      `json:"capture_id"`
}

func (StopClip) Type() string { return api.StopClipCommand }
func (m StopClip) Validate() error {
	if !config.ValidID(string(m.Camera)) || !clipIDPattern.MatchString(m.Capture) {
		return invalid()
	}
	return nil
}

func registerClipCommands(set *admin.CommandRegistrationSet, service *ClipService) error {
	if err := registerManagementCommand(set, func(ctx context.Context, m StartClip) (api.ClipCapture, error) {
		return service.Start(ctx, api.StreamRef{CameraID: m.Camera, StreamID: m.Stream}, m.Request)
	}); err != nil {
		return err
	}
	return registerManagementCommand(set, func(ctx context.Context, m StopClip) (api.ClipCapture, error) {
		return service.Capture(ctx, m.Camera, m.Capture, true)
	})
}
