package httptransport

import (
	"github.com/goliatone/go-admin/admin"
	"github.com/goliatone/go-cam-stream/data/api"
	"github.com/goliatone/go-cam-stream/internal/viewer"
	router "github.com/goliatone/go-router"
)

func (h Routes) registerPatrol(r admin.AdminRouter) {
	const path = "/api/cameras/:camera_id/patrol"
	r.Get(path, func(c router.Context) error {
		result, err := h.Management.Service.Patrol(c.Context(), camera(c))
		return managementResult(c, result, err)
	})
	r.Put(path, func(c router.Context) error {
		var request api.SavePatrolRequest
		if err := decodeManagement(c, &request); err != nil {
			return managementResult(c, nil, err)
		}
		return h.managementDispatch(c, api.SavePatrolCommand, viewer.SavePatrol{Camera: camera(c), Request: request})
	})
	r.Post(path+"/run", func(c router.Context) error {
		var request api.PatrolAction
		if err := decodeManagement(c, &request); err != nil {
			return managementResult(c, nil, err)
		}
		return h.managementDispatch(c, api.RunPatrolCommand, viewer.RunPatrol{Camera: camera(c), Request: request})
	})
	r.Post(path+"/stop", func(c router.Context) error {
		var request api.PatrolAction
		if err := decodeManagement(c, &request); err != nil {
			return managementResult(c, nil, err)
		}
		return h.managementDispatch(c, api.StopPatrolCommand, viewer.StopPatrol{Camera: camera(c), Request: request})
	})
}
