package api

import (
	"time"

	"github.com/goliatone/go-cam-stream/pkg/camstream"
)

const (
	StartTalkCommand          = "camera.talk.start.v1"
	RenewTalkCommand          = "camera.talk.keepalive.v1"
	StopTalkCommand           = "camera.talk.stop.v1"
	CreateSpeakerDraftCommand = "camera.speaker.draft.create.v1"
	CheckSpeakerDraftCommand  = "camera.speaker.draft.check.v1"
	TestSpeakerDraftCommand   = "camera.speaker.draft.verify.v1"
	SaveSpeakerDraftCommand   = "camera.speaker.draft.save.v1"
	CancelSpeakerDraftCommand = "camera.speaker.draft.cancel.v1"
	DisableSpeakerCommand     = "camera.speaker.disable.v1"
)

type StartTalkRequest struct {
	Mutation
	Offer SDPOffer `json:"offer"`
}

func (r StartTalkRequest) Validate() error {
	if err := r.Mutation.Validate(); err != nil {
		return err
	}
	if r.Offer.Type != "offer" || !camstream.TalkAudioSDP(r.Offer.SDP, "sendonly") {
		return camstream.NewError(camstream.CodeInvalidArgument, nil)
	}
	return nil
}

type TalkSession struct {
	ID            string    `json:"session_id"`
	Answer        SDPAnswer `json:"answer"`
	ExpiresAt     time.Time `json:"expires_at"`
	HardExpiresAt time.Time `json:"hard_expires_at"`
}

type TalkLease struct {
	ExpiresAt time.Time `json:"expires_at"`
}

type SpeakerSettings struct {
	Revision        uint64             `json:"revision"`
	State           CameraFeatureState `json:"state"`
	Enabled         bool               `json:"enabled"`
	CatalogRevision CatalogRevision    `json:"catalog_revision"`
}

type CreateSpeakerDraftRequest struct {
	CatalogRevision CatalogRevision `json:"catalog_revision"`
}

type DisableSpeakerRequest struct {
	CatalogRevision  CatalogRevision `json:"catalog_revision"`
	ExpectedRevision uint64          `json:"expected_revision"`
}

type SpeakerDraftAction struct {
	ExpectedRevision uint64 `json:"expected_revision"`
	Confirmed        bool   `json:"confirmed,omitempty"`
}

type SpeakerDraft struct {
	ID        string    `json:"id"`
	Revision  uint64    `json:"revision"`
	ExpiresAt time.Time `json:"expires_at"`
	Checked   bool      `json:"checked"`
	Tested    bool      `json:"tested"`
}
