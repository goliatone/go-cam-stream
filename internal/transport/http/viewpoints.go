package httptransport

import (
	"github.com/goliatone/go-admin/admin"
	"github.com/goliatone/go-cam-stream/data/api"
	"github.com/goliatone/go-cam-stream/internal/viewer"
	router "github.com/goliatone/go-router"
)

func (h Routes) registerViewpoints(r admin.AdminRouter) {
	const path = "/api/cameras/:camera_id/viewpoints"
	const viewpoint = path + "/:viewpoint_id"
	r.Get(path, func(c router.Context) error {
		result, err := h.Management.Service.Viewpoints(c.Context(), camera(c))
		return managementResult(c, result, err)
	})
	r.Post(path, func(c router.Context) error {
		var request api.SaveViewpointRequest
		if err := decodeManagement(c, &request); err != nil {
			return managementResult(c, nil, err)
		}
		return h.managementDispatch(c, api.SaveViewpointCommand, viewer.SaveViewpoint{Camera: camera(c), Request: request})
	})
	r.Post(viewpoint+"/recall", func(c router.Context) error {
		var request api.ViewpointAction
		if err := decodeManagement(c, &request); err != nil {
			return managementResult(c, nil, err)
		}
		return h.managementDispatch(c, api.RecallViewpointCommand, viewer.RecallViewpoint{Camera: camera(c), Viewpoint: c.Param("viewpoint_id"), Request: request})
	})
	r.Delete(viewpoint, func(c router.Context) error {
		var request api.ViewpointMutation
		if err := decodeManagement(c, &request); err != nil {
			return managementResult(c, nil, err)
		}
		return h.managementDispatch(c, api.RemoveViewpointCommand, viewer.RemoveViewpoint{Camera: camera(c), Viewpoint: c.Param("viewpoint_id"), Request: request})
	})
	r.Post("/api/cameras/:camera_id/viewpoint-operations/resolve", func(c router.Context) error {
		var operation api.Mutation
		if err := decodeManagement(c, &operation); err != nil {
			return managementResult(c, nil, err)
		}
		return h.managementDispatch(c, api.ResolveViewpointCommand, viewer.ResolveViewpoint{Camera: camera(c), Operation: operation})
	})
}
