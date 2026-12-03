package viewer

import (
	"slices"
	"time"
	_ "time/tzdata" // IANA zones are available on minimal hosts as well.

	"github.com/goliatone/go-cam-stream/config"
	"github.com/goliatone/go-cam-stream/data/api"
)

const (
	patrolLateness = 3 * time.Second
	maxPatrolSteps = 8
	maxPatrolDwell = 300
	maxPatrolTotal = 900
)

type patrolClock struct {
	zone         *time.Location
	hour, minute int
}

func parsePatrol(schedule api.PatrolSchedule) (patrolClock, error) {
	if len(schedule.Steps) < 2 || len(schedule.Steps) > maxPatrolSteps ||
		schedule.TimeZone == "" || schedule.TimeZone == "Local" || len(schedule.TimeZone) > 128 || len(schedule.StartAt) != 5 {
		return patrolClock{}, invalid()
	}
	zone, err := time.LoadLocation(schedule.TimeZone)
	at, timeErr := time.Parse("15:04", schedule.StartAt)
	if err != nil || timeErr != nil || at.Format("15:04") != schedule.StartAt {
		return patrolClock{}, invalid()
	}
	distinct := make(map[string]bool, len(schedule.Steps))
	total := 0
	for _, step := range schedule.Steps {
		if !config.ValidID(step.ViewpointID) || step.DwellSeconds < 1 || step.DwellSeconds > maxPatrolDwell {
			return patrolClock{}, invalid()
		}
		distinct[step.ViewpointID] = true
		total += step.DwellSeconds
	}
	if len(distinct) < 2 || total > maxPatrolTotal {
		return patrolClock{}, invalid()
	}
	return patrolClock{zone: zone, hour: at.Hour(), minute: at.Minute()}, nil
}

// next finds the first occurrence of the local time on each date. It skips a
// missing DST hour and considers a repeated hour only once.
func (c patrolClock) next(after time.Time) time.Time {
	y, m, d := after.In(c.zone).Date()
	date := time.Date(y, m, d, c.hour, c.minute, 0, 0, time.UTC)
	for day := 0; day < 4; day++ {
		wall := date.AddDate(0, 0, day)
		var first time.Time
		for _, probe := range []time.Time{wall.Add(-24 * time.Hour), wall, wall.Add(24 * time.Hour)} {
			_, offset := probe.In(c.zone).Zone()
			candidate := wall.Add(-time.Duration(offset) * time.Second)
			local := candidate.In(c.zone)
			if local.Year() == wall.Year() && local.YearDay() == wall.YearDay() && local.Hour() == c.hour &&
				local.Minute() == c.minute && (first.IsZero() || candidate.Before(first)) {
				first = candidate
			}
		}
		if first.After(after) {
			return first
		}
	}
	return time.Time{}
}

func copyPatrolSchedule(schedule api.PatrolSchedule) api.PatrolSchedule {
	schedule.Steps = slices.Clone(schedule.Steps)
	return schedule
}
