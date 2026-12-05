package viewer_test

import (
	"context"
	"slices"
	"testing"
	"time"

	"github.com/goliatone/go-cam-stream/config"
	"github.com/goliatone/go-cam-stream/data/api"
	"github.com/goliatone/go-cam-stream/internal/viewer"
	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
)

type patrolDriver struct {
	presetDriver
	reaches chan string
	recall  func(context.Context) error
}

func (d *patrolDriver) RecallPreset(ctx context.Context, binding config.MovementBinding, preset config.DevicePreset) (config.MovementDevice, error) {
	device, err := d.presetDriver.RecallPreset(ctx, binding, preset)
	d.reaches <- preset.Name
	if d.recall != nil {
		err = d.recall(ctx)
	}
	return device, err
}

type patrolFixture struct {
	s      *viewer.CameraManagementService
	v      *viewer.CameraService
	ctx    context.Context
	id     cs.CameraID
	driver *patrolDriver
	store  *viewer.PrivateStateStore
	refs   []api.Viewpoint
}

func newPatrolFixture(t *testing.T, recall func(context.Context) error) patrolFixture {
	t.Helper()
	driver := &patrolDriver{reaches: make(chan string, 10), recall: recall}
	driver.presets = []config.DevicePreset{{Token: "a", Name: "Door"}, {Token: "b", Name: "Gate", Position: config.PresetPosition{Pan: 0.5}}}
	var v *viewer.CameraService
	s, ctx, store, id := viewpointFixture(t, driver, func(o *viewer.ManagementOptions) { v = o.Viewer })
	if err := s.Start(ctx); err != nil {
		t.Fatal(err)
	}
	return patrolFixture{s: s, v: v, ctx: ctx, id: id, driver: driver, store: store, refs: viewpointList(t, s, ctx, id).Viewpoints}
}

func patrolAction(status api.PatrolStatus, n int) api.PatrolAction {
	action := api.PatrolAction{Mutation: mutation(n), CatalogRevision: status.CatalogRevision, ExpectedRevision: status.Revision}
	action.RuntimeEpoch = status.CatalogRevision.RuntimeEpoch
	return action
}

func (f patrolFixture) status(t *testing.T) api.PatrolStatus {
	t.Helper()
	status, err := f.s.Patrol(f.ctx, f.id)
	if err != nil {
		t.Fatal(err)
	}
	return status
}

func (f patrolFixture) save(t *testing.T, enabled bool, dwell int) api.PatrolStatus {
	t.Helper()
	request := api.SavePatrolRequest{PatrolAction: patrolAction(f.status(t), 51), Schedule: api.PatrolSchedule{
		Enabled: enabled, TimeZone: "UTC", StartAt: time.Now().UTC().Truncate(time.Minute).Format("15:04"),
		Steps: []api.PatrolStep{{ViewpointID: f.refs[0].ID, DwellSeconds: dwell}, {ViewpointID: f.refs[1].ID, DwellSeconds: dwell}},
	}}
	status, err := f.s.SavePatrol(f.ctx, f.id, request)
	if err != nil {
		t.Fatal(err)
	}
	replay, err := f.s.SavePatrol(f.ctx, f.id, request)
	if err != nil || replay.Revision != status.Revision {
		t.Fatal("schedule replay did not use its saved revision", replay, err)
	}
	return status
}

func (f patrolFixture) run(t *testing.T, status api.PatrolStatus) {
	t.Helper()
	active, err := f.s.RunPatrol(f.ctx, f.id, patrolAction(status, 52))
	if err != nil || !active.Active {
		t.Fatal("could not start the patrol", active, err)
	}
}

func (f patrolFixture) reached(t *testing.T, want string) {
	t.Helper()
	select {
	case got := <-f.driver.reaches:
		if got != want {
			t.Fatalf("recall reached %q, want %q", got, want)
		}
	case <-time.After(4 * time.Second):
		t.Fatalf("patrol did not recall %q", want)
	}
}

func (f patrolFixture) settled(t *testing.T, want api.PatrolReason) api.PatrolStatus {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		status := f.status(t)
		if !status.Active && status.Reason == want {
			if status.StepEndsAt != nil {
				t.Fatal("settled run still reports a deadline", status)
			}
			return status
		}
		if time.Now().After(deadline) {
			t.Fatalf("patrol did not settle as %q: %+v", want, status)
		}
		time.Sleep(15 * time.Millisecond)
	}
}

func TestPatrolReportsTheCurrentDwellDeadline(t *testing.T) {
	f := newPatrolFixture(t, nil)
	if list, err := f.s.CameraSummaries(f.ctx); err != nil || len(list.Cameras) != 1 || list.Cameras[0].Patrol == nil || list.Cameras[0].Patrol.Active || list.Cameras[0].Patrol.Enabled {
		t.Fatal("expected supported unscheduled camera", list, err)
	}
	f.run(t, f.save(t, true, 2))
	deadlineFor := func(step int) time.Time {
		t.Helper()
		until := time.Now().Add(time.Second)
		for time.Now().Before(until) {
			status := f.status(t)
			if status.Active && status.Step == step && status.StepEndsAt != nil && status.StepEndsAt.After(time.Now()) {
				return *status.StepEndsAt
			}
			time.Sleep(10 * time.Millisecond)
		}
		t.Fatalf("step %d did not report a future deadline", step)
		return time.Time{}
	}
	f.reached(t, "Door")
	first := deadlineFor(1)
	if list, err := f.s.CameraSummaries(f.ctx); err != nil || len(list.Cameras) != 1 || list.Cameras[0].Patrol == nil || !list.Cameras[0].Patrol.Active || list.Cameras[0].Patrol.NextRun == nil {
		t.Fatal("summary omitted active patrol", list, err)
	}
	f.reached(t, "Gate")
	second := deadlineFor(2)
	if !second.After(first) {
		t.Fatalf("new dwell did not replace the deadline: %v then %v", first, second)
	}
	stopped, err := f.s.StopPatrol(f.ctx, f.id, patrolAction(f.status(t), 54))
	if err != nil || stopped.StepEndsAt != nil || stopped.Active {
		t.Fatal("stopped run retained its deadline", stopped, err)
	}
}

func TestPatrolScheduledRouteSkipsMissedOccurrenceAndRestoresFutureSchedule(t *testing.T) {
	f := newPatrolFixture(t, nil)
	saved := f.save(t, true, 1)
	if saved.NextRun == nil || !saved.NextRun.After(time.Now()) {
		t.Fatal("no future scheduled run", saved)
	}
	viewer.DispatchPatrolForTest(f.s, f.ctx, f.id, time.Now().Add(-10*time.Second))
	f.settled(t, api.PatrolMissedStep)
	viewer.DispatchPatrolForTest(f.s, f.ctx, f.id, time.Now().Add(-time.Second))
	f.reached(t, "Door")
	f.reached(t, "Gate")
	f.settled(t, "")
	if err := f.s.Close(f.ctx); err != nil {
		t.Fatal(err)
	}
	fresh, ctx := reloadViewpoints(t, f.store, f.driver)
	if err := fresh.Start(ctx); err != nil {
		t.Fatal(err)
	}
	f.s, f.ctx = fresh, ctx
	state := f.status(t)
	if state.Active || state.NextRun == nil || !state.NextRun.After(time.Now()) || state.Revision != saved.Revision {
		t.Fatal("restart did not restore only the future schedule", state)
	}
}

func TestPatrolManualMoveWaitsForRecallCleanup(t *testing.T) {
	canceled, release := make(chan struct{}), make(chan struct{})
	f := newPatrolFixture(t, func(ctx context.Context) error {
		<-ctx.Done()
		close(canceled)
		<-release
		return ctx.Err()
	})
	defer func() {
		select {
		case <-release:
		default:
			close(release)
		}
	}()
	initialMoves := len(f.driver.calls)
	f.run(t, f.save(t, true, 1))
	f.reached(t, "Door")
	moved := make(chan error, 1)
	go func() { moved <- f.v.Move(f.ctx, f.id, api.MoveRight) }()
	select {
	case <-canceled:
	case <-time.After(time.Second):
		t.Fatal("manual move did not cancel the patrol")
	}
	select {
	case <-moved:
		t.Fatal("manual move returned before recall cleanup")
	default:
	}
	close(release)
	if err := <-moved; err != nil {
		t.Fatal(err)
	}
	status := f.settled(t, api.PatrolManualOverride)
	if status.NextRun == nil || !slices.Equal(f.driver.calls[initialMoves:], []api.MoveDirection{api.MoveRight}) || len(f.driver.reaches) != 0 {
		t.Fatal("manual override did not stop the run and leave the future schedule", status)
	}
}

func TestPatrolRejectsUnverifiedRouteAndInvalidSchedule(t *testing.T) {
	f := newPatrolFixture(t, nil)
	base := api.PatrolSchedule{Enabled: true, TimeZone: "America/Los_Angeles", StartAt: "08:00",
		Steps: []api.PatrolStep{{ViewpointID: f.refs[0].ID, DwellSeconds: 1}, {ViewpointID: f.refs[1].ID, DwellSeconds: 2}}}
	for _, tc := range []struct {
		name   string
		change func(*api.PatrolSchedule)
		code   cs.ErrorCode
	}{
		{"zone", func(s *api.PatrolSchedule) { s.TimeZone = "Unknown/Zone" }, cs.CodeInvalidArgument},
		{"time", func(s *api.PatrolSchedule) { s.StartAt = "24:00" }, cs.CodeInvalidArgument},
		{"dwell", func(s *api.PatrolSchedule) { s.Steps[1].DwellSeconds = 0 }, cs.CodeInvalidArgument},
		{"missing", func(s *api.PatrolSchedule) { s.Steps[1].ViewpointID = "missing" }, cs.CodeNotFound},
	} {
		t.Run(tc.name, func(t *testing.T) {
			schedule := base
			schedule.Steps = slices.Clone(base.Steps)
			tc.change(&schedule)
			_, err := f.s.SavePatrol(f.ctx, f.id, api.SavePatrolRequest{PatrolAction: patrolAction(f.status(t), 60), Schedule: schedule})
			if cs.DescribeError(err).Code != tc.code {
				t.Fatalf("invalid patrol error was %v, expected %s", err, tc.code)
			}
		})
	}
	if f.status(t).Schedule != nil {
		t.Fatal("an invalid schedule was persisted")
	}
}

func TestPatrolSuspendsOnMissingNextViewpoint(t *testing.T) {
	f := newPatrolFixture(t, nil)
	created, err := f.s.SaveViewpoint(f.ctx, f.id, api.SaveViewpointRequest{
		ViewpointMutation: viewpointRequest(viewpointList(t, f.s, f.ctx, f.id), 40), Name: "Managed",
	})
	if err != nil {
		t.Fatal(err)
	}
	f.refs[1] = created.Viewpoint
	f.run(t, f.save(t, true, 2))
	f.reached(t, "Door")
	deadline := time.Now().Add(time.Second)
	for {
		list, err := f.s.Viewpoints(f.ctx, f.id)
		if err == nil {
			_, err = f.s.RemoveViewpoint(f.ctx, f.id, created.Viewpoint.ID, viewpointRequest(list, 56))
			if err == nil {
				break
			}
		}
		if time.Now().After(deadline) {
			t.Fatal("could not remove the next viewpoint during the dwell", err)
		}
		time.Sleep(10 * time.Millisecond)
	}
	status := f.settled(t, api.PatrolViewpointLost)
	if status.NextRun != nil || len(f.driver.reaches) != 0 {
		t.Fatal("missing viewpoint did not suspend the route", status)
	}
	if list, err := f.s.CameraSummaries(f.ctx); err != nil || len(list.Cameras) != 1 || list.Cameras[0].Patrol == nil || list.Cameras[0].Patrol.Reason != api.PatrolViewpointLost || !slices.Contains(list.Cameras[0].Attention, api.CameraAttentionPatrol) {
		t.Fatal("summary omitted suspended patrol attention", list, err)
	}
	plan := *status.Schedule
	plan.Enabled = false
	if _, err = f.s.SavePatrol(f.ctx, f.id, api.SavePatrolRequest{PatrolAction: patrolAction(status, 57), Schedule: plan}); err != nil {
		t.Fatal("could not disable the schedule with a missing viewpoint", err)
	}
}

func TestPatrolUnconfirmedStopFencesMotionAcrossRestart(t *testing.T) {
	f := newPatrolFixture(t, func(context.Context) error { return cs.NewError(cs.CodeCleanupIncomplete, nil) })
	f.run(t, f.save(t, true, 1))
	f.reached(t, "Door")
	state := f.settled(t, api.PatrolCleanupPending)
	if state.NextRun != nil {
		t.Fatal("unconfirmed Stop retained a future run", state)
	}
	if err := f.s.Close(f.ctx); err != nil {
		t.Fatal(err)
	}
	fresh, ctx := reloadViewpoints(t, f.store, f.driver)
	f.s, f.ctx = fresh, ctx
	if status := f.status(t); status.Reason != api.PatrolCleanupPending || status.NextRun != nil {
		t.Fatal("restart erased the Stop obligation", status)
	}
	if _, err := fresh.Viewpoints(ctx, f.id); cs.DescribeError(err).Code != cs.CodeConflict {
		t.Fatal("unconfirmed Stop did not fence the restored device", err)
	}
}

func TestPatrolStopAndCameraRemovalEndTheActiveRun(t *testing.T) {
	for _, event := range []string{"stop", "remove"} {
		t.Run(event, func(t *testing.T) {
			f := newPatrolFixture(t, nil)
			f.run(t, f.save(t, true, 5))
			f.reached(t, "Door")
			switch event {
			case "stop":
				status, err := f.s.StopPatrol(f.ctx, f.id, patrolAction(f.status(t), 54))
				if err != nil || status.Active || status.Reason != api.PatrolStopped {
					t.Fatal("stop did not wait for the active run", status, err)
				}
			case "remove":
				revision := f.status(t).CatalogRevision
				deadline := time.Now().Add(time.Second)
				for n := 60; ; n++ {
					_, err := f.s.RemoveCamera(f.ctx, string(f.id), api.RemoveCameraRequest{Mutation: mutation(n), CatalogRevision: revision})
					if err == nil {
						break
					}
					if time.Now().After(deadline) {
						t.Fatal("camera removal failed during dwell", err)
					}
					time.Sleep(10 * time.Millisecond)
				}
				if _, err := f.s.Patrol(f.ctx, f.id); cs.DescribeError(err).Code != cs.CodeAccessDenied {
					t.Fatal("removed camera retained a patrol", err)
				}
			}
			if len(f.driver.reaches) != 0 {
				t.Fatal("ran a second step after interruption")
			}
		})
	}
}

func TestPatrolSharesReservationAndScheduleAcrossAliases(t *testing.T) {
	f := newPatrolFixture(t, nil)
	input := draftRequest(70)
	input.Endpoint = "rtsp://192.168.1.80:8555/alternate"
	alias := savedCamera(t, f.s, f.ctx, input, 71, f.status(t).CatalogRevision.Generation)
	aliasID := cs.CameraID(alias.CameraID)
	configureViewpointMovement(t, f.s, f.ctx, aliasID, alias.CatalogRevision, 2021, 80)
	first := f.save(t, true, 5)
	second, err := f.s.Patrol(f.ctx, aliasID)
	if err != nil {
		t.Fatal(err)
	}
	views := viewpointList(t, f.s, f.ctx, aliasID).Viewpoints
	schedule := *first.Schedule
	schedule.Steps = []api.PatrolStep{{ViewpointID: views[0].ID, DwellSeconds: 1}, {ViewpointID: views[1].ID, DwellSeconds: 1}}
	if _, err = f.s.SavePatrol(f.ctx, aliasID, api.SavePatrolRequest{PatrolAction: patrolAction(second, 85), Schedule: schedule}); cs.DescribeError(err).Code != cs.CodeConflict {
		t.Fatal("a cross-port alias got a second enabled schedule", err)
	}
	f.run(t, first)
	f.reached(t, "Door")
	if err = f.v.Move(f.ctx, aliasID, api.MoveRight); err != nil {
		t.Fatal("alias could not pause the physical device's route", err)
	}
	f.settled(t, api.PatrolManualOverride)
}

func TestPatrolPrivacyAndRevocationCancelMotion(t *testing.T) {
	for _, event := range []string{"privacy", "revocation"} {
		t.Run(event, func(t *testing.T) {
			stopped := make(chan struct{})
			f := newPatrolFixture(t, func(ctx context.Context) error {
				<-ctx.Done()
				close(stopped)
				return ctx.Err()
			})
			f.run(t, f.save(t, true, 1))
			f.reached(t, "Door")
			switch event {
			case "privacy":
				if err := viewer.PrivacyDuringPatrolForTest(f.v, f.ctx, f.id, func() {
					select {
					case <-stopped:
					default:
						t.Error("privacy proceeded before Stop")
					}
				}); err != nil {
					t.Fatal(err)
				}
				f.settled(t, api.PatrolPrivacy)
			case "revocation":
				if err := viewer.RevokePatrolManagerForTest(f.s, f.ctx); err != nil {
					t.Fatal(err)
				}
				select {
				case <-stopped:
				case <-time.After(time.Second):
					t.Fatal("revocation did not cancel the active motion")
				}
				if _, err := f.s.Patrol(f.ctx, f.id); cs.DescribeError(err).Code != cs.CodeAccessDenied {
					t.Fatal("revoked actor retained patrol access", err)
				}
			}
		})
	}
}
