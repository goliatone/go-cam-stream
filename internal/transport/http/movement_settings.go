package httptransport

import (
	"github.com/goliatone/go-admin/admin"
	"github.com/goliatone/go-cam-stream/data/api"
	"github.com/goliatone/go-cam-stream/internal/viewer"
	router "github.com/goliatone/go-router"
)

func (h Routes) registerMovementSettings(r admin.AdminRouter) {
	const settings = "/api/cameras/:camera_id/settings/movement"
	const draft = settings + "/drafts/:draft_id"
	r.Get(settings, func(c router.Context) error {
		view, err := h.Management.Service.MovementSettings(c.Context(), camera(c))
		return managementResult(c, view, err)
	})
	r.Post(settings+"/drafts", func(c router.Context) error {
		var request api.CreateMovementDraftRequest
		if err := decodeManagement(c, &request); err != nil {
			return managementResult(c, nil, err)
		}
		return h.managementDispatch(c, api.CreateMovementDraftCommand, viewer.CreateMovementDraft{CameraID: camera(c), Request: request})
	})
	r.Post(draft+"/check", func(c router.Context) error {
		var request api.MovementDraftAction
		if err := decodeManagement(c, &request); err != nil {
			return managementResult(c, nil, err)
		}
		return h.managementDispatch(c, api.CheckMovementDraftCommand, viewer.CheckMovementDraft{CameraID: camera(c), DraftID: c.Param("draft_id"), Request: request})
	})
	r.Post(draft+"/test-move", func(c router.Context) error {
		var request api.TestMovementDraftRequest
		if err := decodeManagement(c, &request); err != nil {
			return managementResult(c, nil, err)
		}
		return h.managementDispatch(c, api.TestMovementDraftCommand, viewer.TestMovementDraft{CameraID: camera(c), DraftID: c.Param("draft_id"), Request: request})
	})
	r.Post(draft+"/save", func(c router.Context) error {
		var request api.SaveMovementDraftRequest
		if err := decodeManagement(c, &request); err != nil {
			return managementResult(c, nil, err)
		}
		return h.managementDispatch(c, api.SaveMovementDraftCommand, viewer.SaveMovementDraft{CameraID: camera(c), DraftID: c.Param("draft_id"), Request: request})
	})
	r.Delete(draft, func(c router.Context) error {
		var request api.Mutation
		if err := decodeManagement(c, &request); err != nil {
			return managementResult(c, nil, err)
		}
		return h.managementDispatch(c, api.CancelMovementDraftCommand, viewer.CancelMovementDraft{CameraID: camera(c), DraftID: c.Param("draft_id"), Request: request})
	})
}
