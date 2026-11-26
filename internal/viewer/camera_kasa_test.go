package viewer_test

import (
	"bytes"
	"encoding/json"
	"testing"

	"github.com/goliatone/go-cam-stream/config"
	"github.com/goliatone/go-cam-stream/data/api"
	"github.com/goliatone/go-cam-stream/internal/viewer"
	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
)

func TestManagedKasaSaveAndReloadWithRTSP(t *testing.T) {
	service, actor, store := saveFixture(t, func(o *viewer.ManagementOptions) {
		policy, err := viewer.NewManagementPolicy(config.Management{Enabled: true, Principals: []string{"manager"}, ExperimentalKasaOnboarding: true}, "installation")
		if err != nil {
			t.Fatal(err)
		}
		o.Policy = policy
	})
	_, rtsp := testedDraft(t, service, actor)
	if _, err := service.SaveCamera(actor, rtsp); err != nil {
		t.Fatal(err)
	}
	caps, err := service.Capabilities(actor)
	if err != nil || len(caps.PlaybackConnections) != 2 || caps.PlaybackConnections[1] != api.PlaybackKasa {
		t.Fatalf("missing Kasa capability: %v, %v", caps, err)
	}
	request := api.CreateDraftRequest{
		Mutation: mutation(10), ConnectionType: api.PlaybackKasa, Name: "Entry", Host: "127.0.0.1",
		Authentication: api.AuthenticationCredentials,
		Credentials:    &api.Credentials{Username: "account@example.test", Password: "private-fixture-password"},
	}
	draft, save := testedSave(t, service, actor, request, 11, 2)
	if draft.Endpoint != "127.0.0.1:19443" || draft.ConnectionType != api.PlaybackKasa {
		t.Fatalf("wrong Kasa review: %v", draft)
	}
	if _, err = service.SaveCamera(actor, save); err != nil {
		t.Fatal(err)
	}
	settings, err := service.CameraSettings(actor, draft.CandidateID)
	if err != nil || settings.ConnectionType != api.PlaybackKasa || settings.Endpoint != draft.Endpoint {
		t.Fatalf("saved Kasa settings: %v, %v", settings, err)
	}
	for _, response := range []any{draft, settings} {
		raw, err := json.Marshal(response)
		if err != nil || bytes.Contains(raw, []byte(request.Credentials.Username)) || bytes.Contains(raw, []byte(request.Credentials.Password)) {
			t.Fatal("sensitive field in Kasa response")
		}
	}

	conflict := request
	conflict.Mutation = mutation(20)
	conflict.Endpoint = "rtsp://127.0.0.1/other"
	if _, err = service.CreateDraft(actor, conflict); cs.DescribeError(err).Code != cs.CodeInvalidArgument {
		t.Fatalf("mixed protocol fields accepted: %v", err)
	}
	edit, err := service.CredentialDraft(actor, api.CredentialDraftRequest{
		Mutation: mutation(21), CameraID: draft.CandidateID, Host: "127.0.0.1", Port: 19444,
		Credentials: api.Credentials{Password: "rotated-fixture-password"},
	})
	if err != nil || edit.Endpoint != "127.0.0.1:19444" || edit.ConnectionType != api.PlaybackKasa {
		t.Fatalf("Kasa edit failed: %v, %v", edit, err)
	}
	preview, err := service.CreateTest(actor, edit.ID, api.CreateTestRequest{
		Mutation: mutation(22), ExpectedRevision: edit.Revision, Offer: api.SDPOffer{Type: "offer", SDP: "v=0\r\n"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = service.CompleteTest(actor, edit.ID, preview.ID, api.CompleteTestRequest{
		Mutation: mutation(23), ExpectedRevision: edit.Revision, Evidence: api.FrameEvidence{Method: "frames_decoded", Frames: 3, Width: 640, Height: 360},
	}); err != nil {
		t.Fatal(err)
	}
	editSave := api.SaveCameraRequest{Mutation: mutation(24), DraftID: edit.ID, ExpectedRevision: edit.Revision, CatalogRevision: settings.CatalogRevision}
	if _, err = service.SaveCamera(actor, editSave); err != nil {
		t.Fatal(err)
	}

	state, err := store.Load(actor)
	if err != nil {
		t.Fatal(err)
	}
	defer clear(state.Payload)
	if !bytes.Contains(state.Payload, []byte(`"schema":2`)) {
		t.Fatal("Kasa data must use schema v2")
	}
	if _, err := viewer.PrepareManagedRollback(actor, store, "v1"); cs.DescribeError(err).Code != cs.CodeUnsupported {
		t.Fatalf("downgrade did not refuse Kasa data: %v", err)
	}
	after, err := store.Load(actor)
	if err != nil || after.Revision != state.Revision || !bytes.Equal(after.Payload, state.Payload) {
		t.Fatal("rollback refusal changed durable state")
	}
	defer clear(after.Payload)
	restarted, freshActor, _ := managementFixture(t, func(o *viewer.ManagementOptions) {
		o.Epoch = "restart"
		o.Repository = store
	})
	if err = restarted.InitializeManagedState(freshActor, after); err != nil {
		t.Fatal(err)
	}
	got, err := restarted.CameraSettings(freshActor, draft.CandidateID)
	if err != nil || got.Endpoint != edit.Endpoint || got.ConnectionType != api.PlaybackKasa {
		t.Fatalf("Kasa settings lost on reload: %v, %v", got, err)
	}
	caps, err = restarted.Capabilities(freshActor)
	if err != nil || len(caps.PlaybackConnections) != 1 || caps.PlaybackConnections[0] != api.PlaybackRTSP {
		t.Fatalf("default must advertise RTSP only: %v %v", caps, err)
	}
	request.Mutation = api.Mutation{OperationKey: mutation(25).OperationKey, RuntimeEpoch: "restart"}
	if _, err = restarted.CreateDraft(freshActor, request); cs.DescribeError(err).Code != cs.CodeUnsupported {
		t.Fatalf("direct Kasa creation bypassed opt-in: %v", err)
	}
	if _, err = restarted.SaveCamera(freshActor, editSave); err != nil {
		t.Fatalf("Kasa edit receipt lost on reload: %v", err)
	}
}
