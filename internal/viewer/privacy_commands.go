package viewer

import (
	"context"

	"github.com/goliatone/go-admin/admin"
	"github.com/goliatone/go-cam-stream/config"
	"github.com/goliatone/go-cam-stream/data/api"
	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
)

type SetPrivacy struct {
	Camera  cs.CameraID                 `json:"camera_id"`
	Request api.SetDevicePrivacyRequest `json:"request"`
}

func (SetPrivacy) Type() string { return api.SetDevicePrivacyCommand }

func (m SetPrivacy) Validate() error {
	if !config.ValidID(string(m.Camera)) {
		return invalid()
	}
	return validatePrivacyRequest(m.Request)
}

func validatePrivacyRequest(request api.SetDevicePrivacyRequest) error {
	if err := request.Mutation.Validate(); err != nil {
		return err
	}
	if request.Enabled == nil || request.CatalogRevision.Generation == 0 || request.CatalogRevision.RuntimeEpoch != request.RuntimeEpoch {
		return invalid()
	}
	return nil
}

func RegisterPrivacy(bus *admin.CommandBus, service *PrivacyService) (admin.CommandRegistrationHandle, error) {
	set, err := bus.NewRegistrationSet("camstream.privacy")
	if err != nil {
		return nil, err
	}
	if err = registerManagementCommand(set, func(ctx context.Context, message SetPrivacy) (api.DevicePrivacySettings, error) {
		return service.Set(ctx, message.Camera, message.Request)
	}); err != nil {
		return nil, err
	}
	return set.Commit()
}
