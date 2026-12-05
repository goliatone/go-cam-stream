package viewer

import (
	"context"
	"net/netip"
	"slices"
	"time"

	"github.com/goliatone/go-cam-stream/config"
	"github.com/goliatone/go-cam-stream/data/api"
	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
)

type managedPatrol struct {
	Actor           string                  `json:"actor"`
	Revision        uint64                  `json:"revision"`
	Operation       api.Mutation            `json:"operation"`
	Fingerprint     string                  `json:"fingerprint"`
	Schedule        api.PatrolSchedule      `json:"schedule"`
	Key             config.ControlDeviceKey `json:"device_key"`
	Device          config.MovementDevice   `json:"device"`
	Endpoint        netip.AddrPort          `json:"endpoint"`
	BindingRevision string                  `json:"binding_revision"`
	InMotion        bool                    `json:"in_motion,omitempty"`
	Suspended       api.PatrolReason        `json:"suspended,omitempty"`
}

func (p managedPatrol) valid(owner string) bool {
	_, err := parsePatrol(p.Schedule)
	return err == nil && p.Actor == owner && config.ValidLogin(p.Actor) && p.Revision != 0 &&
		p.Operation.Validate() == nil && config.ValidID(p.Fingerprint) &&
		config.ValidID(string(p.Key)) && config.ValidID(string(p.Device.Identity)) &&
		config.ValidID(p.Device.Target) && config.ValidID(p.BindingRevision) &&
		p.Endpoint.Addr().IsPrivate() && p.Endpoint.Addr().Zone() == "" && p.Endpoint.Port() != 0 &&
		(p.Suspended == "" || suspendsPatrol(p.Suspended))
}

func (p managedPatrol) matches(target viewpointTarget) bool {
	return p.Key == target.key && p.Device == target.binding.Device &&
		p.Endpoint == target.binding.Connection.Endpoint && p.BindingRevision == target.binding.Revision
}

func (p managedPatrol) missingManagedViewpoint(stored *managedViewpoints) bool {
	var items []savedViewpoint
	if stored != nil {
		items = stored.Items
	}
	for _, step := range p.Schedule.Steps {
		if savedViewpointID(step.ViewpointID) && !slices.ContainsFunc(items, func(point savedViewpoint) bool { return point.ID == step.ViewpointID }) {
			return true
		}
	}
	return false
}

func suspendsPatrol(reason api.PatrolReason) bool {
	switch reason {
	case api.PatrolPrivacy, api.PatrolAccessRevoked, api.PatrolBindingChanged, api.PatrolViewpointLost, api.PatrolCleanupPending, api.PatrolMoveFailed:
		return true
	default:
		return false
	}
}

type patrolProgress struct {
	revision uint64
	clock    patrolClock
	next     time.Time
	run      *activePatrol
	reason   api.PatrolReason
}

type activePatrol struct {
	lease      *patrolLease
	done       chan struct{}
	step       int
	stepEndsAt time.Time
}

func (s *CameraManagementService) patrolRecord(id cs.CameraID) *managedPatrol {
	for i := range s.durable.Cameras {
		if s.durable.Cameras[i].ID == id {
			return s.durable.Cameras[i].Patrol
		}
	}
	return nil
}

// storePatrol is called with the management gate held.
func (s *CameraManagementService) storePatrol(ctx context.Context, id cs.CameraID, patrol managedPatrol) error {
	next := copyManagedCatalog(s.durable)
	i := slices.IndexFunc(next.Cameras, func(record ManagedRecord) bool { return record.ID == id })
	if i == -1 || !patrol.valid(next.Cameras[i].Creator) {
		next.Destroy()
		return storageFailure()
	}
	next.Schema = 2
	next.Cameras[i].Patrol = &patrol
	return s.commitPrepared(ctx, &pendingCameraSave{catalog: next, metadataOnly: true})
}

// Restore the physical fence before the host admits even manual moves.
func (s *CameraService) restorePatrolMotion(records []ManagedRecord) {
	s.mu.Lock()
	defer s.mu.Unlock()
	state := s.catalogState.Load()
	for _, record := range records {
		p := record.Patrol
		if p == nil || !p.InMotion {
			continue
		}
		recovery := &motionRecovery{driver: config.MovementONVIF, endpoint: p.Endpoint, device: p.Device}
		s.uncertainMotion[p.Key] = recovery
		for id, item := range state.cameras {
			if item.Movement != nil && item.Movement.Device.SameTarget(p.Device) {
				s.uncertainMotion[state.deviceKeys[id]] = recovery
			}
		}
	}
}
