package viewer_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/goliatone/go-cam-stream/config"
	"github.com/goliatone/go-cam-stream/data/api"
	"github.com/goliatone/go-cam-stream/internal/viewer"
	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
)

type presetDriver struct {
	movementVerifierFake
	presets                          []config.DevicePreset
	created, recalled, removed       int
	loseCreate, loseRemove, noRead   bool
	skipCreate, skipRemove           bool
	noReadAfterCreate                bool
	ackOverride                      string
	beforeCreate, afterRemoteObserve func()
	beforeInventory, beforeRecall    func()
}

func (f *presetDriver) ListPresets(ctx context.Context, binding config.MovementBinding) (config.PresetInventory, error) {
	if f.beforeInventory != nil {
		f.beforeInventory()
	}
	device, err := f.VerifyMovement(ctx, binding.Connection)
	if f.noRead {
		return config.PresetInventory{}, cs.NewError(cs.CodeCameraUnreachable, nil)
	}
	if f.created > 0 && f.afterRemoteObserve != nil {
		fn := f.afterRemoteObserve
		f.afterRemoteObserve = nil
		fn()
	}
	return config.PresetInventory{Device: device, Capacity: 8, Presets: slices.Clone(f.presets)}, err
}

func (f *presetDriver) CreatePreset(_ context.Context, _ config.MovementBinding, marker string) (string, error) {
	if f.beforeCreate != nil {
		f.beforeCreate()
	}
	if f.skipCreate {
		f.noRead = true
		return "", cs.NewError(cs.CodeCameraUnreachable, nil)
	}
	f.created++
	token := fmt.Sprintf("private-preset-%d", f.created)
	f.presets = append(f.presets, config.DevicePreset{Token: token, Name: marker, Position: config.PresetPosition{Pan: 0.12}})
	if f.noReadAfterCreate {
		f.noRead = true
	}
	if f.loseCreate {
		f.noRead = true
		return "", cs.NewError(cs.CodeCameraUnreachable, nil)
	}
	if f.ackOverride != "" {
		return f.ackOverride, nil
	}
	return token, nil
}

func (f *presetDriver) RecallPreset(ctx context.Context, binding config.MovementBinding, preset config.DevicePreset) (config.MovementDevice, error) {
	if f.beforeRecall != nil {
		f.beforeRecall()
	}
	if !slices.Contains(f.presets, preset) {
		return config.MovementDevice{}, cs.NewError(cs.CodeConflict, nil)
	}
	f.recalled++
	device, err := f.VerifyMovement(ctx, binding.Connection)
	if f.moveErr != nil {
		err = f.moveErr
	}
	return device, err
}

func (f *presetDriver) RemovePreset(_ context.Context, _ config.MovementBinding, preset config.DevicePreset) error {
	if !slices.Contains(f.presets, preset) {
		return cs.NewError(cs.CodeConflict, nil)
	}
	if f.skipRemove {
		f.noRead = true
		return cs.NewError(cs.CodeCameraUnreachable, nil)
	}
	f.removed++
	f.presets = slices.DeleteFunc(f.presets, func(entry config.DevicePreset) bool { return entry == preset })
	if f.loseRemove {
		f.noRead = true
		return cs.NewError(cs.CodeCameraUnreachable, nil)
	}
	return nil
}

func viewpointFixture(t *testing.T, driver viewer.CameraMover, setup ...func(*viewer.ManagementOptions)) (*viewer.CameraManagementService, context.Context, *viewer.PrivateStateStore, cs.CameraID) {
	t.Helper()
	s, ctx, store := saveFixture(t, append(setup, func(o *viewer.ManagementOptions) {
		o.Viewer.RegisterMovementAdapters(map[string]viewer.CameraMover{config.MovementONVIF: driver})
	})...)
	input := draftRequest(1)
	input.Endpoint = "rtsp://192.168.1.80:8554/live"
	saved := savedCamera(t, s, ctx, input, 2, 1)
	id := cs.CameraID(saved.CameraID)
	configureViewpointMovement(t, s, ctx, id, saved.CatalogRevision, 0, 11)
	return s, ctx, store, id
}

func configureViewpointMovement(t *testing.T, s *viewer.CameraManagementService, ctx context.Context, id cs.CameraID, revision api.CatalogRevision, port uint16, firstOperation int) {
	t.Helper()
	draft, err := s.CreateMovementDraft(ctx, id, api.CreateMovementDraftRequest{
		Mutation: mutation(firstOperation), CatalogRevision: revision, Port: port,
		Credentials: &api.Credentials{Username: "local-user", Password: "local-password"},
	})
	if err != nil {
		t.Fatal(err)
	}
	checked, err := s.CheckMovementDraft(ctx, id, draft.ID, api.MovementDraftAction{Mutation: mutation(firstOperation + 1), ExpectedRevision: draft.Revision})
	if err != nil {
		t.Fatal(err)
	}
	tested, err := s.TestMovementDraft(ctx, id, draft.ID, api.TestMovementDraftRequest{
		MovementDraftAction: api.MovementDraftAction{Mutation: mutation(firstOperation + 2), ExpectedRevision: checked.Revision}, Direction: api.MoveLeft,
	})
	if err != nil {
		t.Fatal(err)
	}
	_, err = s.SaveMovementDraft(ctx, id, draft.ID, api.SaveMovementDraftRequest{
		MovementDraftAction: api.MovementDraftAction{Mutation: mutation(firstOperation + 3), ExpectedRevision: tested.Revision},
		Confirmed:           true, Enabled: true,
	})
	if err != nil {
		t.Fatal(err)
	}
}

func reloadViewpoints(t *testing.T, store *viewer.PrivateStateStore, driver viewer.CameraMover) (*viewer.CameraManagementService, context.Context) {
	t.Helper()
	next, ctx, _ := managementFixture(t, func(o *viewer.ManagementOptions) {
		o.Repository, o.Epoch = store, "restarted"
		o.Viewer.RegisterMovementAdapters(map[string]viewer.CameraMover{config.MovementONVIF: driver})
	})
	state, err := store.Load(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer clear(state.Payload)
	if err = next.InitializeManagedState(ctx, state); err != nil {
		t.Fatal(err)
	}
	return next, ctx
}

func viewpointList(t *testing.T, s *viewer.CameraManagementService, ctx context.Context, id cs.CameraID) api.ViewpointList {
	t.Helper()
	list, err := s.Viewpoints(ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	return list
}

func viewpointRequest(list api.ViewpointList, n int) api.ViewpointMutation {
	action := api.ViewpointAction{Mutation: mutation(n), CatalogRevision: list.CatalogRevision}
	action.RuntimeEpoch = list.CatalogRevision.RuntimeEpoch
	return api.ViewpointMutation{ViewpointAction: action, ExpectedRevision: list.Revision}
}

func TestViewpointRenameKeepsPresetAndOriginalReceipt(t *testing.T) {
	vendor := config.DevicePreset{Token: "vendor-token", Name: "Garden"}
	driver := &presetDriver{presets: []config.DevicePreset{vendor}}
	s, ctx, _, id := viewpointFixture(t, driver)
	list := viewpointList(t, s, ctx, id)
	if _, err := s.SaveViewpoint(ctx, id, api.SaveViewpointRequest{ViewpointMutation: viewpointRequest(list, 25), Name: "No", ViewpointID: list.Viewpoints[0].ID}); cs.DescribeError(err).Code != cs.CodeAccessDenied {
		t.Fatal("camera-native label was writable", err)
	}
	saved, err := s.SaveViewpoint(ctx, id, api.SaveViewpointRequest{ViewpointMutation: viewpointRequest(list, 26), Name: "Porch"})
	if err != nil {
		t.Fatal(err)
	}
	list = viewpointList(t, s, ctx, id)
	request := api.SaveViewpointRequest{ViewpointMutation: viewpointRequest(list, 27), Name: "Front door", ViewpointID: saved.Viewpoint.ID}
	rename, err := s.SaveViewpoint(ctx, id, request)
	if err != nil || rename.Viewpoint.Name != "Front door" || rename.Viewpoint.ID != saved.Viewpoint.ID || driver.created != 1 || driver.removed != 0 {
		t.Fatal("rename changed the device inventory or reference", rename, err)
	}
	if replay, err := s.ResolveViewpoint(ctx, id, request.Mutation); err != nil || replay != rename {
		t.Fatal("lost rename reply could not be resolved", replay, err)
	}
}

func TestViewpointLostWritesRecoverAcrossRestartAndProtectVendorPresets(t *testing.T) {
	vendor := config.DevicePreset{Token: "vendor-private-token", Name: "Existing view"}
	driver := &presetDriver{presets: []config.DevicePreset{vendor}, noReadAfterCreate: true, loseRemove: true}
	s, ctx, store, id := viewpointFixture(t, driver)
	list := viewpointList(t, s, ctx, id)
	if !list.CanManage || len(list.Viewpoints) != 1 || list.Viewpoints[0].Managed {
		t.Fatal("vendor listing did not have permission-scoped actions", list)
	}
	vendorRef := list.Viewpoints[0].ID
	if _, err := s.RemoveViewpoint(ctx, id, vendorRef, viewpointRequest(list, 18)); cs.DescribeError(err).Code != cs.CodeAccessDenied || driver.removed != 0 {
		t.Fatal("vendor preset could be removed", err)
	}
	if _, err := s.Viewpoints(viewer.WithPrincipal(ctx, "other"), id); cs.DescribeError(err).Code != cs.CodeAccessDenied {
		t.Fatal("non-owner could list managed viewpoints", err)
	}

	req := api.SaveViewpointRequest{ViewpointMutation: viewpointRequest(list, 20), Name: "Driveway"}
	driver.beforeCreate = func() {
		state, err := store.Load(ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer clear(state.Payload)
		if !strings.Contains(string(state.Payload), req.OperationKey) {
			t.Fatal("intent was missing when the remote mutation started")
		}
	}
	if _, err := s.SaveViewpoint(ctx, id, req); api.ManagementPublicError(err).Error.Code != string(api.CodeSaveUnknown) {
		t.Fatal("lost reply reported a definite outcome", err)
	}
	driver.noRead = false
	s, ctx = reloadViewpoints(t, store, driver)
	pending := viewpointList(t, s, ctx, id)
	if pending.Pending == nil || *pending.Pending != req.Mutation || len(pending.Viewpoints) != 1 {
		t.Fatal("unconfirmed preset became visible", pending)
	}
	first, err := s.ResolveViewpoint(ctx, id, req.Mutation)
	if err != nil || !first.Viewpoint.Managed || first.Viewpoint.Name != req.Name || driver.created != 1 {
		t.Fatal("original creation was not recovered exactly once", first, err)
	}
	if replay, err := s.SaveViewpoint(ctx, id, req); err != nil || replay != first || driver.created != 1 {
		t.Fatal("durable creation replay", replay, err)
	}
	changed := req
	changed.Name = "Changed intent"
	if _, err := s.SaveViewpoint(ctx, id, changed); api.ManagementPublicError(err).Error.Code != string(api.CodeOperationConflict) {
		t.Fatal("a different intent reused the original key", err)
	}

	list = viewpointList(t, s, ctx, id)
	wire, _ := json.Marshal(list)
	if len(list.Viewpoints) != 2 || strings.Contains(string(wire), vendor.Token) ||
		strings.Contains(string(wire), driver.presets[1].Token) || strings.Contains(string(wire), driver.presets[1].Name) {
		t.Fatal("list did not return two opaque references")
	}
	action := viewpointRequest(list, 21).ViewpointAction
	for range 2 {
		if _, err = s.RecallViewpoint(ctx, id, vendorRef, action); err != nil {
			t.Fatal("authorized vendor recall", err)
		}
	}
	if driver.recalled != 1 {
		t.Fatal("replayed recall moved more than once", driver.recalled)
	}
	if _, err = s.RecallViewpoint(viewer.WithPrincipal(ctx, "other"), id, vendorRef, action); cs.DescribeError(err).Code != cs.CodeAccessDenied {
		t.Fatal("non-owner could recall", err)
	}
	owned := driver.presets[1]
	driver.presets[1].Name = "Vendor replacement"
	if _, err = s.RemoveViewpoint(ctx, id, first.Viewpoint.ID, viewpointRequest(list, 22)); cs.DescribeError(err).Code != cs.CodeNotFound || driver.removed != 0 {
		t.Fatal("a replaced remote token could be deleted", err)
	}
	driver.presets[1] = owned

	remove := viewpointRequest(list, 23)
	if _, err = s.RemoveViewpoint(ctx, id, first.Viewpoint.ID, remove); api.ManagementPublicError(err).Error.Code != string(api.CodeSaveUnknown) {
		t.Fatal("lost deletion reply reported a definite outcome", err)
	}
	driver.noRead = false
	fresh, actor := reloadViewpoints(t, store, driver)
	last, err := fresh.ResolveViewpoint(actor, id, remove.Mutation)
	if err != nil || !last.Removed || last.Viewpoint.ID != first.Viewpoint.ID || driver.removed != 1 || !slices.Equal(driver.presets, []config.DevicePreset{vendor}) {
		t.Fatal("recovered deletion modified an unrelated camera preset", last, err)
	}
}

type refusedViewpointAckCommit struct {
	viewer.ManagedStateRepository
}

func (r refusedViewpointAckCommit) Commit(ctx context.Context, revision uint64, state viewer.ManagedState) (viewer.CommitOutcome, error) {
	if strings.Contains(string(state.Payload), "acknowledged_token") {
		return viewer.CommitNotCommitted, api.ManagementFailure(api.CodeStorageUnavailable)
	}
	return r.ManagedStateRepository.Commit(ctx, revision, state)
}

func TestViewpointUnverifiedCreateNeverConfersOwnership(t *testing.T) {
	for _, tc := range []struct {
		name          string
		ack, initial  string
		failAckCommit bool
		loseReply     bool
	}{
		{name: "contradictory reply", ack: "another-token", initial: string(api.CodeViewpointUnverified)},
		{name: "contradictory reply with failed commit", ack: "another-token", failAckCommit: true, initial: string(api.CodeSaveUnknown)},
		{name: "lost camera reply", loseReply: true, initial: string(api.CodeSaveUnknown)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			driver := &presetDriver{ackOverride: tc.ack, loseCreate: tc.loseReply}
			s, ctx, store, id := viewpointFixture(t, driver)
			if tc.failAckCommit {
				viewer.SetManagedRepositoryForTest(s, refusedViewpointAckCommit{store})
			}
			req := api.SaveViewpointRequest{ViewpointMutation: viewpointRequest(viewpointList(t, s, ctx, id), 30), Name: "Ambiguous"}
			if _, err := s.SaveViewpoint(ctx, id, req); api.ManagementPublicError(err).Error.Code != tc.initial {
				t.Fatal("unexpected create outcome", err)
			}
			driver.noRead, driver.loseCreate, driver.ackOverride = false, false, ""
			s, ctx = reloadViewpoints(t, store, driver)
			for range 2 {
				if _, err := s.ResolveViewpoint(ctx, id, req.Mutation); api.ManagementPublicError(err).Error.Code != string(api.CodeViewpointUnverified) {
					t.Fatal("recovery accepted ownership or left the operation pending", err)
				}
			}
			list := viewpointList(t, s, ctx, id)
			if list.Pending != nil || len(list.Viewpoints) != 1 || list.Viewpoints[0].Managed ||
				list.Viewpoints[0].Name != "Camera viewpoint" || driver.created != 1 {
				t.Fatal("expected a single opaque, device-owned preset", list)
			}
			if _, err := s.RemoveViewpoint(ctx, id, list.Viewpoints[0].ID, viewpointRequest(list, 31)); cs.DescribeError(err).Code != cs.CodeAccessDenied {
				t.Fatal("an unverified preset could be removed", err)
			}
			fresh := api.SaveViewpointRequest{ViewpointMutation: viewpointRequest(list, 32), Name: "Verified"}
			if result, err := s.SaveViewpoint(ctx, id, fresh); err != nil || !result.Viewpoint.Managed || driver.created != 2 {
				t.Fatal("unverified ownership blocked a fresh save", result, err)
			}
		})
	}
}

func TestViewpointFinalCommitRecoveryAndRecallStopInterlock(t *testing.T) {
	driver := &presetDriver{}
	s, ctx, store, id := viewpointFixture(t, driver)
	req := api.SaveViewpointRequest{ViewpointMutation: viewpointRequest(viewpointList(t, s, ctx, id), 30), Name: "Front door"}
	restore := func() {}
	driver.afterRemoteObserve = func() { restore = viewer.FailManagedSyncForTest(store) }
	_, err := s.SaveViewpoint(ctx, id, req)
	restore()
	if api.ManagementPublicError(err).Error.Code != string(api.CodeSaveUnknown) {
		t.Fatal("an unconfirmed local commit was acknowledged", err)
	}
	created, err := s.ResolveViewpoint(ctx, id, req.Mutation)
	if err != nil || driver.created != 1 {
		t.Fatal("local commit recovery replayed the device write", created, err)
	}
	driver.moveErr = cs.NewError(cs.CodeCleanupIncomplete, nil)
	list := viewpointList(t, s, ctx, id)
	action := viewpointRequest(list, 31).ViewpointAction
	if _, err = s.RecallViewpoint(ctx, id, created.Viewpoint.ID, action); cs.DescribeError(err).Code != cs.CodeCleanupIncomplete {
		t.Fatal("preset recall did not propagate its unconfirmed Stop", err)
	}
	action.Mutation = mutation(32)
	if _, err = s.RecallViewpoint(ctx, id, created.Viewpoint.ID, action); cs.DescribeError(err).Code != cs.CodeConflict || driver.recalled != 1 {
		t.Fatal("a second move bypassed the physical motion fence", err)
	}
}

func TestViewpointUnappliedWritesReleaseDeviceAcrossRestart(t *testing.T) {
	for _, remove := range []bool{false, true} {
		name := "save"
		if remove {
			name = "remove"
		}
		t.Run(name, func(t *testing.T) {
			driver := &presetDriver{}
			s, ctx, store, id := viewpointFixture(t, driver)
			list := viewpointList(t, s, ctx, id)
			var first api.Mutation
			var owned string
			if remove {
				created, err := s.SaveViewpoint(ctx, id, api.SaveViewpointRequest{ViewpointMutation: viewpointRequest(list, 30), Name: "Porch"})
				if err != nil {
					t.Fatal(err)
				}
				owned = created.Viewpoint.ID
				driver.skipRemove = true
				req := viewpointRequest(viewpointList(t, s, ctx, id), 31)
				first = req.Mutation
				if _, err := s.RemoveViewpoint(ctx, id, owned, req); api.ManagementPublicError(err).Error.Code != string(api.CodeSaveUnknown) {
					t.Fatal("remove outcome was known without inventory", err)
				}
			} else {
				driver.skipCreate = true
				req := api.SaveViewpointRequest{ViewpointMutation: viewpointRequest(list, 30), Name: "Porch"}
				first = req.Mutation
				if _, err := s.SaveViewpoint(ctx, id, req); api.ManagementPublicError(err).Error.Code != string(api.CodeSaveUnknown) {
					t.Fatal("save outcome was known without inventory", err)
				}
			}
			driver.noRead, driver.skipCreate, driver.skipRemove = false, false, false
			s, ctx = reloadViewpoints(t, store, driver)
			for range 2 {
				if _, err := s.ResolveViewpoint(ctx, id, first); api.ManagementPublicError(err).Error.Code != string(api.CodeViewpointNotApplied) {
					t.Fatal("unchanged inventory did not settle the original key", err)
				}
			}
			list = viewpointList(t, s, ctx, id)
			if list.Pending != nil {
				t.Fatal("unapplied write still pending", list)
			}
			fresh := viewpointRequest(list, 32)
			if remove {
				if change, err := s.RemoveViewpoint(ctx, id, owned, fresh); err != nil || !change.Removed || driver.removed != 1 {
					t.Fatal("fresh remove could not run", change, err)
				}
			} else if change, err := s.SaveViewpoint(ctx, id, api.SaveViewpointRequest{ViewpointMutation: fresh, Name: "Porch"}); err != nil || !change.Viewpoint.Managed || driver.created != 1 {
				t.Fatal("fresh save could not run", change, err)
			}
		})
	}
}

func TestViewpointRecoveryFollowsOnlyReverifiedDeviceAndProfile(t *testing.T) {
	for _, tc := range []struct {
		name, identity, target string
	}{
		{name: "same camera and profile at a new port"},
		{name: "different camera", identity: "replacement"},
		{name: "different profile", target: "alternate"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			driver := &presetDriver{noReadAfterCreate: true}
			s, ctx, store, id := viewpointFixture(t, driver)
			list := viewpointList(t, s, ctx, id)
			req := api.SaveViewpointRequest{ViewpointMutation: viewpointRequest(list, 30), Name: "Porch"}
			if _, err := s.SaveViewpoint(ctx, id, req); api.ManagementPublicError(err).Error.Code != string(api.CodeSaveUnknown) {
				t.Fatal("expected durable acknowledgement with missing readback", err)
			}
			driver.noRead, driver.noReadAfterCreate = false, false
			driver.identity, driver.target = tc.identity, tc.target
			configureViewpointMovement(t, s, ctx, id, list.CatalogRevision, 2021, 31)
			s, ctx = reloadViewpoints(t, store, driver)
			outcome, err := s.ResolveViewpoint(ctx, id, req.Mutation)
			if tc.identity != "" || tc.target != "" {
				if api.ManagementPublicError(err).Error.Code != string(api.CodeRevisionConflict) {
					t.Fatal("different device/profile settled the original operation", outcome, err)
				}
				return
			}
			if err != nil || !outcome.Viewpoint.Managed || driver.created != 1 {
				t.Fatal("could not recover through the reverified port", outcome, err)
			}
			list = viewpointList(t, s, ctx, id)
			if list.Pending != nil {
				t.Fatal("new port left the device fenced", list)
			}
			next := api.SaveViewpointRequest{ViewpointMutation: viewpointRequest(list, 40), Name: "Next"}
			if _, err := s.SaveViewpoint(ctx, id, next); err != nil || driver.created != 2 {
				t.Fatal("new port could not manage viewpoints", err)
			}
		})
	}
}

func TestViewpointIOReservesOnlyItsPhysicalDevice(t *testing.T) {
	for _, operation := range []string{"list", "recall", "save"} {
		t.Run(operation, func(t *testing.T) {
			vendor := config.DevicePreset{Token: "vendor-token", Name: "Porch"}
			driver := &presetDriver{presets: []config.DevicePreset{vendor}}
			s, ctx, _, id := viewpointFixture(t, driver)
			input := draftRequest(40)
			input.Endpoint = "rtsp://192.168.1.81:8554/live"
			other := savedCamera(t, s, ctx, input, 41, viewpointList(t, s, ctx, id).CatalogRevision.Generation)
			list := viewpointList(t, s, ctx, id)

			started, release := make(chan struct{}), make(chan struct{})
			block := func() {
				close(started)
				<-release
			}
			var run func() error
			switch operation {
			case "list":
				driver.beforeInventory = block
				run = func() error { _, err := s.Viewpoints(ctx, id); return err }
			case "recall":
				driver.beforeRecall = block
				run = func() error {
					_, err := s.RecallViewpoint(ctx, id, list.Viewpoints[0].ID, viewpointRequest(list, 50).ViewpointAction)
					return err
				}
			case "save":
				driver.beforeCreate = block
				run = func() error {
					_, err := s.SaveViewpoint(ctx, id, api.SaveViewpointRequest{ViewpointMutation: viewpointRequest(list, 50), Name: "Saved"})
					return err
				}
			}
			finished := make(chan error, 1)
			go func() { finished <- run() }()
			defer func() {
				close(release)
				if err := <-finished; err != nil {
					t.Error("the original operation failed after unrelated management changed the catalog", err)
				}
			}()
			select {
			case <-started:
			case <-time.After(2 * time.Second):
				t.Fatal("viewpoint operation failed to reach the controlled device")
			}
			independent, cancel := context.WithTimeout(ctx, 2*time.Second)
			defer cancel()
			if _, err := s.Viewpoints(independent, id); cs.DescribeError(err).Code != cs.CodeConflict {
				t.Fatal("a second operation bypassed the same device slot", err)
			}
			_, err := s.RenameCamera(independent, other.CameraID, api.RenameCameraRequest{
				Mutation: mutation(51), Name: "Independent camera", CatalogRevision: other.CatalogRevision,
			})
			if errors.Is(err, context.DeadlineExceeded) {
				t.Fatal("unrelated rename was blocked by device I/O")
			}
			if err != nil {
				t.Fatal(err)
			}
		})
	}
}
