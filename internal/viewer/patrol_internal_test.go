package viewer

import (
	"context"
	"maps"
	"testing"
	"time"

	"github.com/goliatone/go-cam-stream/config"
	"github.com/goliatone/go-cam-stream/data/api"
	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
)

func TestPatrolClockHandlesSkippedAndRepeatedLocalTimes(t *testing.T) {
	for _, tc := range []struct{ at, after, want string }{
		{"02:30", "2026-03-08T00:00:00Z", "2026-03-09T09:30:00Z"},
		{"01:30", "2026-11-01T00:00:00Z", "2026-11-01T08:30:00Z"},
		{"01:30", "2026-11-01T08:30:00Z", "2026-11-02T09:30:00Z"},
	} {
		schedule := api.PatrolSchedule{TimeZone: "America/Los_Angeles", StartAt: tc.at,
			Steps: []api.PatrolStep{{ViewpointID: "a", DwellSeconds: 1}, {ViewpointID: "b", DwellSeconds: 2}}}
		clock, err := parsePatrol(schedule)
		after, _ := time.Parse(time.RFC3339, tc.after)
		if err != nil || clock.next(after).UTC().Format(time.RFC3339) != tc.want {
			t.Fatalf("next occurrence after %s was %v, want %s: %v", tc.after, clock.next(after), tc.want, err)
		}
	}
}

func DispatchPatrolForTest(s *CameraManagementService, ctx context.Context, id cs.CameraID, due time.Time) {
	_ = s.acquire(ctx)
	s.patrol.progress[id].next = due
	s.release()
	s.dispatchPatrols(ctx, time.Now())
}

func RevokePatrolManagerForTest(s *CameraManagementService, ctx context.Context) error {
	if err := s.acquire(ctx); err != nil {
		return err
	}
	defer s.release()
	catalog, err := MergeManagedCatalog(ctx, s.options.Base, s.durable, nil, s.options.MaxSources)
	if err != nil {
		return err
	}
	revision := s.options.Viewer.CatalogRevision()
	revision.Generation++
	return s.options.Viewer.PublishCatalog(catalog, revision, []string{"other"}, nil)
}

type patrolPrivacyTestDriver struct {
	turnedOn func()
}

func (d patrolPrivacyTestDriver) WritePrivacy(_ context.Context, _ bool) (config.PrivacyPhase, error) {
	d.turnedOn()
	return config.PrivacyOn, nil
}
func (patrolPrivacyTestDriver) ReadPrivacy(context.Context) (config.PrivacyPhase, error) {
	return config.PrivacyOn, nil
}

func PrivacyDuringPatrolForTest(v *CameraService, ctx context.Context, id cs.CameraID, turnedOn func()) error {
	v.mu.Lock()
	next := *v.catalogState.Load()
	next.cameras = maps.Clone(next.cameras)
	item := next.cameras[id]
	item.Privacy = config.PrivacyOff
	next.cameras[id] = item
	v.catalogState.Store(&next)
	v.mu.Unlock()
	enable := true
	return v.resolveDevicePrivacy(ctx, id, &enable, patrolPrivacyTestDriver{turnedOn}, func(context.Context, config.PrivacyPhase) error { return nil })
}
