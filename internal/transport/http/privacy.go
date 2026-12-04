package httptransport

import (
	"github.com/goliatone/go-admin/admin"
	"github.com/goliatone/go-cam-stream/data/api"
	"github.com/goliatone/go-cam-stream/internal/viewer"
	router "github.com/goliatone/go-router"
)

func (h Routes) registerPrivacy(r admin.AdminRouter) {
	service := h.Management.Privacy
	if service == nil {
		return
	}
	const path = "/api/cameras/:camera_id/settings/privacy"
	r.Get(path, func(c router.Context) error {
		value, err := service.Settings(c.Context(), camera(c))
		return managementResult(c, value, err)
	})
	r.Put(path, func(c router.Context) error {
		var request api.SetDevicePrivacyRequest
		if err := decodeManagement(c, &request); err != nil {
			return managementResult(c, nil, err)
		}
		return h.managementDispatch(c, api.SetDevicePrivacyCommand, viewer.SetPrivacy{Camera: camera(c), Request: request})
	})
}
