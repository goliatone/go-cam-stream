package httptransport

import (
	"net/http"

	"github.com/goliatone/go-admin/admin"
	"github.com/goliatone/go-cam-stream/data/api"
	"github.com/goliatone/go-cam-stream/internal/viewer"
	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
	"github.com/goliatone/go-command"
	router "github.com/goliatone/go-router"
)

func (h Routes) registerTalk(r admin.AdminRouter) {
	service := h.Management.Talk
	if service == nil {
		return
	}
	const cameraPath = "/api/cameras/:camera_id"
	const talk = cameraPath + "/talk-sessions"
	const speaker = cameraPath + "/settings/speaker"
	r.Post(talk, func(c router.Context) error {
		if !h.Ready() {
			return managementResult(c, nil, cs.NewError(cs.CodeBackendUnavailable, nil))
		}
		var request api.StartTalkRequest
		if err := decodeManagement(c, &request); err != nil {
			return managementResult(c, nil, err)
		}
		return h.managementDispatch(c, api.StartTalkCommand, viewer.StartTalk{Camera: camera(c), Request: request})
	})
	r.Post(talk+"/:session_id/keepalive", func(c router.Context) error {
		if err := noBody(c); err != nil {
			return managementResult(c, nil, err)
		}
		return h.managementDispatch(c, api.RenewTalkCommand, viewer.RenewTalk{Camera: camera(c), Session: c.Param("session_id")})
	})
	r.Delete(talk+"/:session_id", func(c router.Context) error {
		if err := noBody(c); err != nil {
			return managementResult(c, nil, err)
		}
		return h.talkNoContent(c, api.StopTalkCommand, viewer.StopTalk{Camera: camera(c), Session: c.Param("session_id")})
	})
	r.Get(speaker, func(c router.Context) error {
		value, err := service.Settings(c.Context(), camera(c))
		return managementResult(c, value, err)
	})
	r.Post(speaker+"/drafts", func(c router.Context) error {
		var body api.CreateSpeakerDraftRequest
		if err := decodeManagement(c, &body); err != nil {
			return managementResult(c, nil, err)
		}
		return h.managementDispatch(c, api.CreateSpeakerDraftCommand, viewer.CreateSpeakerDraft{Camera: camera(c), Request: body})
	})
	r.Post(speaker+"/disable", func(c router.Context) error {
		var body api.DisableSpeakerRequest
		if err := decodeManagement(c, &body); err != nil {
			return managementResult(c, nil, err)
		}
		return h.managementDispatch(c, api.DisableSpeakerCommand, viewer.DisableSpeaker{Camera: camera(c), Request: body})
	})
	draft := speaker + "/drafts/:draft_id"
	r.Post(draft+"/check", h.speakerDraftAction(api.CheckSpeakerDraftCommand, func(m viewer.SpeakerDraftTarget) any { return viewer.CheckSpeakerDraft(m) }))
	r.Post(draft+"/verify", h.speakerDraftAction(api.TestSpeakerDraftCommand, func(m viewer.SpeakerDraftTarget) any { return viewer.TestSpeakerDraft(m) }))
	r.Post(draft+"/save", h.speakerDraftAction(api.SaveSpeakerDraftCommand, func(m viewer.SpeakerDraftTarget) any { return viewer.SaveSpeakerDraft(m) }))
	r.Delete(draft, func(c router.Context) error {
		var body api.SpeakerDraftAction
		if err := decodeManagement(c, &body); err != nil {
			return managementResult(c, nil, err)
		}
		return h.talkNoContent(c, api.CancelSpeakerDraftCommand, viewer.CancelSpeakerDraft{Camera: camera(c), ID: c.Param("draft_id"), Action: body})
	})
}

func (h Routes) speakerDraftAction(name string, message func(viewer.SpeakerDraftTarget) any) func(router.Context) error {
	return func(c router.Context) error {
		var body api.SpeakerDraftAction
		if err := decodeManagement(c, &body); err != nil {
			return managementResult(c, nil, err)
		}
		return h.managementDispatch(c, name, message(viewer.SpeakerDraftTarget{Camera: camera(c), ID: c.Param("draft_id"), Action: body}))
	}
}

func (h Routes) talkNoContent(c router.Context, name string, msg any) error {
	_, err := h.Bus.DispatchByNameWithOutcome(c.Context(), name, map[string]any{"_message": msg}, nil, command.DispatchOptions{Mode: command.ExecutionModeInline})
	if err != nil {
		return managementResult(c, nil, err)
	}
	return c.NoContent(http.StatusNoContent)
}
