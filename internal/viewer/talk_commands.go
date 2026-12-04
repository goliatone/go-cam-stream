package viewer

import (
	"context"

	"github.com/goliatone/go-admin/admin"
	"github.com/goliatone/go-cam-stream/config"
	"github.com/goliatone/go-cam-stream/data/api"
	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
)

type StartTalk struct {
	Camera  cs.CameraID          `json:"camera_id"`
	Request api.StartTalkRequest `json:"request"`
}

func (StartTalk) Type() string { return api.StartTalkCommand }
func (m StartTalk) Validate() error {
	if !config.ValidID(string(m.Camera)) {
		return invalid()
	}
	return m.Request.Validate()
}

type TalkTarget struct {
	Camera  cs.CameraID `json:"camera_id"`
	Session string      `json:"session_id"`
}

func (m TalkTarget) Validate() error {
	if !config.ValidID(string(m.Camera)) || !clipIDPattern.MatchString(m.Session) {
		return invalid()
	}
	return nil
}

type RenewTalk TalkTarget

func (RenewTalk) Type() string      { return api.RenewTalkCommand }
func (m RenewTalk) Validate() error { return TalkTarget(m).Validate() }

type StopTalk TalkTarget

func (StopTalk) Type() string      { return api.StopTalkCommand }
func (m StopTalk) Validate() error { return TalkTarget(m).Validate() }

type SpeakerSelection struct {
	Camera  cs.CameraID                   `json:"camera_id"`
	Request api.CreateSpeakerDraftRequest `json:"request"`
}

func (m SpeakerSelection) Validate() error {
	if !config.ValidID(string(m.Camera)) || m.Request.CatalogRevision.Generation == 0 || !clipIDPattern.MatchString(m.Request.CatalogRevision.RuntimeEpoch) {
		return invalid()
	}
	return nil
}

type CreateSpeakerDraft SpeakerSelection

func (CreateSpeakerDraft) Type() string      { return api.CreateSpeakerDraftCommand }
func (m CreateSpeakerDraft) Validate() error { return SpeakerSelection(m).Validate() }

type DisableSpeaker struct {
	Camera  cs.CameraID               `json:"camera_id"`
	Request api.DisableSpeakerRequest `json:"request"`
}

func (DisableSpeaker) Type() string { return api.DisableSpeakerCommand }
func (m DisableSpeaker) Validate() error {
	return (SpeakerSelection{Camera: m.Camera, Request: api.CreateSpeakerDraftRequest{CatalogRevision: m.Request.CatalogRevision}}).Validate()
}

type SpeakerDraftTarget struct {
	Camera cs.CameraID            `json:"camera_id"`
	ID     string                 `json:"draft_id"`
	Action api.SpeakerDraftAction `json:"request"`
}

func (m SpeakerDraftTarget) Validate() error {
	if !config.ValidID(string(m.Camera)) || !clipIDPattern.MatchString(m.ID) || m.Action.ExpectedRevision == 0 {
		return invalid()
	}
	return nil
}

type CheckSpeakerDraft SpeakerDraftTarget

func (CheckSpeakerDraft) Type() string      { return api.CheckSpeakerDraftCommand }
func (m CheckSpeakerDraft) Validate() error { return SpeakerDraftTarget(m).Validate() }

type TestSpeakerDraft SpeakerDraftTarget

func (TestSpeakerDraft) Type() string      { return api.TestSpeakerDraftCommand }
func (m TestSpeakerDraft) Validate() error { return SpeakerDraftTarget(m).Validate() }

type SaveSpeakerDraft SpeakerDraftTarget

func (SaveSpeakerDraft) Type() string      { return api.SaveSpeakerDraftCommand }
func (m SaveSpeakerDraft) Validate() error { return SpeakerDraftTarget(m).Validate() }

type CancelSpeakerDraft SpeakerDraftTarget

func (CancelSpeakerDraft) Type() string      { return api.CancelSpeakerDraftCommand }
func (m CancelSpeakerDraft) Validate() error { return SpeakerDraftTarget(m).Validate() }

func RegisterTalk(bus *admin.CommandBus, s *TalkService) (admin.CommandRegistrationHandle, error) {
	set, err := bus.NewRegistrationSet("camstream.talk")
	if err != nil {
		return nil, err
	}
	for _, register := range []func() error{
		func() error {
			return registerManagementCommand(set, func(ctx context.Context, m StartTalk) (api.TalkSession, error) {
				return s.Start(ctx, m.Camera, m.Request)
			})
		},
		func() error {
			return registerManagementCommand(set, func(ctx context.Context, m RenewTalk) (api.TalkLease, error) {
				return s.Renew(ctx, m.Camera, m.Session)
			})
		},
		func() error {
			return registerManagementCommand(set, func(ctx context.Context, m StopTalk) (struct{}, error) {
				return struct{}{}, s.Stop(ctx, m.Camera, m.Session)
			})
		},
		func() error {
			return registerManagementCommand(set, func(ctx context.Context, m CreateSpeakerDraft) (api.SpeakerDraft, error) {
				return s.CreateDraft(ctx, m.Camera, m.Request.CatalogRevision)
			})
		},
		func() error {
			return registerManagementCommand(set, func(ctx context.Context, m CheckSpeakerDraft) (api.SpeakerDraft, error) {
				return s.VerifyDraft(ctx, m.Camera, m.ID, m.Action, false)
			})
		},
		func() error {
			return registerManagementCommand(set, func(ctx context.Context, m TestSpeakerDraft) (api.SpeakerDraft, error) {
				return s.VerifyDraft(ctx, m.Camera, m.ID, m.Action, true)
			})
		},
		func() error {
			return registerManagementCommand(set, func(ctx context.Context, m SaveSpeakerDraft) (api.SpeakerSettings, error) {
				return s.SaveSpeaker(ctx, m.Camera, m.ID, m.Action, api.CatalogRevision{}, 0)
			})
		},
		func() error {
			return registerManagementCommand(set, func(ctx context.Context, m CancelSpeakerDraft) (struct{}, error) {
				return struct{}{}, s.CancelDraft(ctx, m.Camera, m.ID, m.Action.ExpectedRevision)
			})
		},
		func() error {
			return registerManagementCommand(set, func(ctx context.Context, m DisableSpeaker) (api.SpeakerSettings, error) {
				return s.SaveSpeaker(ctx, m.Camera, "", api.SpeakerDraftAction{}, m.Request.CatalogRevision, m.Request.ExpectedRevision)
			})
		},
	} {
		if err = register(); err != nil {
			return nil, err
		}
	}
	return set.Commit()
}
