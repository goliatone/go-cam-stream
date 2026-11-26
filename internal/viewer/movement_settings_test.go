package viewer_test

import (
	"context"
	"testing"

	"github.com/goliatone/go-cam-stream/config"
	"github.com/goliatone/go-cam-stream/data/api"
	"github.com/goliatone/go-cam-stream/internal/viewer"
	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
)

type movementVerifierFake struct {
	calls     []api.MoveDirection
	identity  string
	target    string
	firmware  string
	checkErr  error
	moveErr   error
	stopCalls int
}

func (f *movementVerifierFake) Supports(config.MovementConnection) bool { return true }

func (f *movementVerifierFake) VerifyMovement(context.Context, config.MovementConnection) (config.MovementDevice, error) {
	identity := f.identity
	if identity == "" {
		identity = "fixture"
	}
	target := f.target
	if target == "" {
		target = "main"
	}
	return config.MovementDevice{Identity: config.VerifiedControlKey(identity), Firmware: f.firmware, Target: target}, f.checkErr
}

func (f *movementVerifierFake) Nudge(_ context.Context, _ config.MovementConnection, direction api.MoveDirection) error {
	f.calls = append(f.calls, direction)
	return f.moveErr
}

func (f *movementVerifierFake) NudgeVerified(ctx context.Context, connection config.MovementConnection, direction api.MoveDirection, expected config.MovementDevice) (config.MovementDevice, error) {
	device, err := f.VerifyMovement(ctx, connection)
	if err != nil {
		return config.MovementDevice{}, err
	}
	if !expected.Accepts(device) {
		return device, cs.NewError(cs.CodeConflict, nil)
	}
	return device, f.Nudge(ctx, connection, direction)
}

func (f *movementVerifierFake) StopMovement(ctx context.Context, connection config.MovementConnection, expected config.MovementDevice) error {
	device, err := f.VerifyMovement(ctx, connection)
	if err != nil || !expected.SameTarget(device) {
		return cs.NewError(cs.CodeConflict, nil)
	}
	f.stopCalls++
	return nil
}

type interruptedChangeRepository struct {
	viewer.ManagedStateRepository
	previous  viewer.ManagedState
	recovered bool
}

func (r *interruptedChangeRepository) Commit(ctx context.Context, revision uint64, state viewer.ManagedState) (viewer.CommitOutcome, error) {
	if !r.recovered {
		return viewer.CommitUnknown, nil
	}
	return r.ManagedStateRepository.Commit(ctx, revision, state)
}

func (r *interruptedChangeRepository) Recover(context.Context) (viewer.ManagedState, viewer.CommitOutcome, error) {
	r.recovered = true
	return r.previous, viewer.CommitNotCommitted, nil
}

func TestManagedMovementVerificationSaveAndRecovery(t *testing.T) {
	var cameras *viewer.CameraService
	s, ctx, store := saveFixture(t, func(o *viewer.ManagementOptions) { cameras = o.Viewer })
	driver := &movementVerifierFake{firmware: "fixture-v1"}
	cameras.RegisterMovementAdapters(map[string]viewer.CameraMover{config.MovementONVIF: driver})
	input := draftRequest(1)
	input.Endpoint = "rtsp://192.168.1.33:8554/live"
	_, save := testedSave(t, s, ctx, input, 2, 1)
	saved, err := s.SaveCamera(ctx, save)
	if err != nil {
		t.Fatal(err)
	}
	id := cs.CameraID(saved.CameraID)
	if _, err := s.MovementSettings(actor("other"), id); cs.DescribeError(err).Code != cs.CodeAccessDenied {
		t.Fatalf("other manager read settings: %v", err)
	}
	req := api.CreateMovementDraftRequest{Mutation: mutation(11), CatalogRevision: saved.CatalogRevision, InvertPan: true,
		Credentials: &api.Credentials{Username: "controlled-user", Password: "controlled-password"}}
	d, err := s.CreateMovementDraft(ctx, id, req)
	if err != nil {
		t.Fatal(err)
	}
	if camera, err := cameras.Camera(ctx, id); err != nil || camera.CanMove {
		t.Fatalf("untested camera advertised movement: %v %v", camera, err)
	}
	check := api.MovementDraftAction{Mutation: mutation(12), ExpectedRevision: d.Revision}
	driver.checkErr = cs.NewError(cs.CodeAuthenticationFailed, nil)
	if _, err := s.CheckMovementDraft(ctx, id, d.ID, check); cs.DescribeError(err).Code != cs.CodeAuthenticationFailed {
		t.Fatalf("wrong sign-in misclassified: %v", err)
	}
	driver.checkErr = nil
	check.Mutation = mutation(13)
	checked, err := s.CheckMovementDraft(ctx, id, d.ID, check)
	if err != nil || !checked.Checked || len(driver.calls) != 0 {
		t.Fatalf("read-only check result: %+v %v", checked, err)
	}
	test := api.TestMovementDraftRequest{
		MovementDraftAction: api.MovementDraftAction{Mutation: mutation(14), ExpectedRevision: checked.Revision},
		Direction:           api.MoveLeft,
	}
	tested, err := s.TestMovementDraft(ctx, id, d.ID, test)
	if err != nil || !tested.Tested || len(driver.calls) != 1 || driver.calls[0] != api.MoveRight {
		t.Fatalf("movement did not execute with inversion: %+v %v %v", tested, driver.calls, err)
	}
	if _, err := s.TestMovementDraft(ctx, id, d.ID, test); err != nil || len(driver.calls) != 1 {
		t.Fatalf("test request replay moved again: %v", err)
	}
	write := api.SaveMovementDraftRequest{
		MovementDraftAction: api.MovementDraftAction{Mutation: mutation(15), ExpectedRevision: tested.Revision},
		Confirmed:           true, Enabled: true,
	}
	prior, err := store.Load(ctx)
	if err != nil {
		t.Fatal(err)
	}
	viewer.SetManagedRepositoryForTest(s, &interruptedChangeRepository{ManagedStateRepository: store, previous: prior})
	rename := api.RenameCameraRequest{Mutation: mutation(30), Name: "Pending rename", CatalogRevision: saved.CatalogRevision}
	if _, err = s.RenameCamera(ctx, saved.CameraID, rename); api.ManagementPublicError(err).Error.Code != string(api.CodeSaveUnknown) {
		t.Fatalf("expected uncertain predecessor: %v", err)
	}
	if _, err = s.SaveMovementDraft(ctx, id, d.ID, write); api.ManagementPublicError(err).Error.Code != string(api.CodeOperationInProgress) {
		t.Fatalf("expected refusal behind pending change: %v", err)
	}
	lookup := api.OperationLookup{Kind: api.OperationMovementSave, DraftID: d.ID}
	if result, err := s.Operation(ctx, write.OperationKey, saved.CameraID, write.RuntimeEpoch, lookup); err != nil ||
		result.Kind != api.OperationMovementSave || result.State != api.OperationNotCommitted {
		t.Fatalf("movement lookup did not distinguish a refused save: %+v %v", result, err)
	}
	lookup.DraftID = "other-draft"
	_, err = s.Operation(ctx, write.OperationKey, saved.CameraID, write.RuntimeEpoch, lookup)
	assertCode(t, err, cs.CodeAccessDenied)
	lookup.DraftID = d.ID
	if result, err := s.Operation(ctx, rename.OperationKey, saved.CameraID, rename.RuntimeEpoch); err != nil || result.State != api.OperationNotCommitted {
		t.Fatalf("expected predecessor to settle without changing the catalog: %+v %v", result, err)
	}
	write.Mutation = mutation(31)
	change, err := s.SaveMovementDraft(ctx, id, d.ID, write)
	if err != nil {
		t.Fatal(err)
	}
	settings, err := s.MovementSettings(ctx, id)
	if err != nil || settings.State != api.FeatureVerified || !settings.Enabled || !settings.InvertPan || settings.CatalogRevision != change.CatalogRevision {
		t.Fatalf("saved movement settings: %+v %v", settings, err)
	}
	if _, err := s.SaveMovementDraft(ctx, id, d.ID, write); err != nil {
		t.Fatalf("repeat save without its draft: %v", err)
	}
	op, err := s.Operation(ctx, write.OperationKey, saved.CameraID, "earlier-epoch", lookup)
	if err != nil || op.State != api.OperationSucceeded || op.Change == nil || *op.Change != change {
		t.Fatalf("durable movement lookup did not recover the result: %+v %v", op, err)
	}
	driver.moveErr = cs.NewError(cs.CodeCleanupIncomplete, nil)
	assertCode(t, cameras.Move(ctx, id, api.MoveUp), cs.CodeCleanupIncomplete)
	assertCode(t, cameras.Move(ctx, id, api.MoveUp), cs.CodeConflict)
	if camera, err := cameras.Camera(ctx, id); err != nil || camera.CanMove || !camera.CanConfigureMovement {
		t.Fatalf("cleanup should fence motion while preserving Settings: %+v %v", camera, err)
	}
	req.Mutation, req.CatalogRevision = mutation(16), change.CatalogRevision
	recovery, err := s.CreateMovementDraft(ctx, id, req)
	if err != nil {
		t.Fatal(err)
	}
	driver.identity = "replacement"
	_, err = s.CheckMovementDraft(ctx, id, recovery.ID, api.MovementDraftAction{Mutation: mutation(17), ExpectedRevision: recovery.Revision})
	assertCode(t, err, cs.CodeCleanupIncomplete)
	driver.identity, driver.target = "", "replacement-profile"
	_, err = s.CheckMovementDraft(ctx, id, recovery.ID, api.MovementDraftAction{Mutation: mutation(18), ExpectedRevision: recovery.Revision})
	assertCode(t, err, cs.CodeCleanupIncomplete)
	if driver.stopCalls != 0 {
		t.Fatal("Stop was sent to a mismatched device or profile")
	}
	assertCode(t, cameras.Move(ctx, id, api.MoveUp), cs.CodeConflict)
	driver.target = ""
	if _, err := s.CheckMovementDraft(ctx, id, recovery.ID, api.MovementDraftAction{Mutation: mutation(19), ExpectedRevision: recovery.Revision}); err != nil || driver.stopCalls != 1 {
		t.Fatalf("uncertain Stop recovery: %d %v", driver.stopCalls, err)
	}
	driver.moveErr = nil
	driver.firmware = "fixture-v2"
	if err := cameras.Move(ctx, id, api.MoveUp); cs.DescribeError(err).Code != cs.CodeConflict {
		t.Fatalf("changed firmware allowed movement: %v", err)
	}
	if settings, err := s.MovementSettings(ctx, id); err != nil || settings.State != api.FeatureNeedsCheck {
		t.Fatalf("firmware change status: %+v %v", settings, err)
	}
	state, err := store.Load(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer clear(state.Payload)
	managed, err := viewer.DecodeManagedCatalog(state)
	if err != nil {
		t.Fatal(err)
	}
	defer managed.Destroy()
	if managed.Schema != 2 || managed.Cameras[0].Movement == nil || managed.Cameras[0].Movement.Firmware != "fixture-v1" ||
		managed.Cameras[0].Movement.Target != "main" {
		t.Fatal("committed movement proof missing")
	}

	edit, err := s.CredentialDraft(ctx, api.CredentialDraftRequest{Mutation: mutation(20), CameraID: saved.CameraID, Endpoint: "rtsp://192.168.1.34:8554/live"})
	if err != nil {
		t.Fatal(err)
	}
	passProbe(t, s, ctx, edit, 21)
	if _, err = s.SaveCamera(ctx, api.SaveCameraRequest{Mutation: mutation(23), DraftID: edit.ID, ExpectedRevision: edit.Revision, CatalogRevision: cameras.CatalogRevision()}); err != nil {
		t.Fatal(err)
	}
	retargeted, destroy := savedCredential(t, store)
	defer destroy()
	record := retargeted.Cameras[0]
	if record.Binding.Selected != "192.168.1.34" || record.Association != nil || record.Movement == nil ||
		!record.Movement.NeedsCheck || record.Movement.Target != "" || record.Movement.CredentialID != "" || len(retargeted.Credentials) != 0 {
		t.Fatal("address edit retained the previous device or its separate movement sign-in")
	}
	view, err := s.MovementSettings(ctx, id)
	if err != nil || view.State != api.FeatureNeedsCheck || view.Enabled {
		t.Fatalf("retargeted Settings: %+v %v", view, err)
	}
}
