package viewer

import (
	"context"
	"errors"
	"slices"
	"sync"
	"sync/atomic"
	"time"

	"github.com/goliatone/go-cam-stream/config"
	"github.com/goliatone/go-cam-stream/data/api"
	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
)

// CameraService adds immutable startup catalog/access policy to the public
// coordinator. It owns principal bindings, not another media lifecycle engine.
type CameraService struct {
	talk                 *TalkService
	privacy              *PrivacyService
	core                 *cs.Service
	clips                *ClipService
	deviceRecordings     *DeviceRecordingService
	timeout              time.Duration
	catalogState         atomic.Pointer[catalogSnapshot]
	publication          sync.Mutex
	mu                   sync.Mutex
	owners               map[cs.SessionID]string // bounded by the core's MaxSessionRecords
	admissions           map[cs.CameraID]int
	updating             map[cs.CameraID]bool
	controlEdits         map[config.ControlDeviceKey]bool
	movement             cameraMovement
	uncertainMotion      map[config.ControlDeviceKey]*motionRecovery
	privacyBlocked       map[config.ControlDeviceKey]bool
	privacyChanging      map[config.ControlDeviceKey]bool
	privacyCleanupFailed map[config.ControlDeviceKey]bool
	activeWork           map[*deviceWork]bool
	staleMovement        map[cs.CameraID]string
}

// NewCameraService snapshots a catalog from config.Prepare. Provider-owned typed
// config values must be immutable. The composition root owns core/backend Start
// and Close; this constructor performs no backend or credential I/O.
func NewCameraService(core *cs.Service, catalog config.Catalog, timeout time.Duration) (*CameraService, error) {
	if core == nil || timeout <= 0 {
		return nil, invalid()
	}
	s := &CameraService{
		core: core, timeout: timeout, owners: map[cs.SessionID]string{},
		admissions: map[cs.CameraID]int{}, updating: map[cs.CameraID]bool{},
		controlEdits:         map[config.ControlDeviceKey]bool{},
		uncertainMotion:      map[config.ControlDeviceKey]*motionRecovery{},
		privacyBlocked:       map[config.ControlDeviceKey]bool{},
		privacyChanging:      map[config.ControlDeviceKey]bool{},
		privacyCleanupFailed: map[config.ControlDeviceKey]bool{},
		activeWork:           map[*deviceWork]bool{},
		staleMovement:        map[cs.CameraID]string{},
		movement:             cameraMovement{active: map[config.ControlDeviceKey]bool{}},
	}
	snapshot, err := newCatalogSnapshot(catalog, api.CatalogRevision{}, nil)
	if err != nil {
		return nil, err
	}
	s.restorePrivacyFence(snapshot)
	s.catalogState.Store(snapshot)
	return s, nil
}

func (s *CameraService) CreateSession(ctx context.Context, camera cs.CameraID, stream cs.StreamID, request api.CreateSessionRequest) (api.Session, error) {
	s.mu.Lock()
	ctx = s.captureCatalog(ctx)
	item, err := s.require(ctx, camera, stream, view)
	if err != nil {
		s.mu.Unlock()
		return api.Session{}, err
	}
	if s.privacyBlocked[s.snapshot(ctx).deviceKeys[camera]] {
		s.mu.Unlock()
		if s.privacy != nil {
			// The caller can view this camera. Privacy interrupts its stream
			// without turning the viewer's credential into an access failure.
			return api.Session{}, cs.NewError(cs.CodeStreamUnavailable, nil)
		}
		return api.Session{}, denied()
	}
	if s.updating[camera] {
		s.mu.Unlock()
		return api.Session{}, cs.NewError(cs.CodeCameraBusy, nil)
	}
	key := s.snapshot(ctx).deviceKeys[camera]
	login := principal(ctx)
	ctx, finish := s.trackDeviceWork(ctx, key, "", func(state *catalogSnapshot) bool {
		return state.deviceKeys[camera] == key && state.access[login][scope{camera, stream}].view
	})
	s.admissions[camera]++
	s.mu.Unlock()
	defer finish()
	defer func() {
		s.mu.Lock()
		s.admissions[camera]--
		if s.admissions[camera] == 0 {
			delete(s.admissions, camera)
		}
		s.mu.Unlock()
	}()
	if err = request.Validate(); err != nil {
		return api.Session{}, err
	}
	state, err := s.core.CreateSession(ctx, item.Camera, stream, cs.Offer{SDP: request.Offer.SDP})
	if state.ID != "" {
		s.mu.Lock()
		s.owners[state.ID] = principal(ctx)
		s.mu.Unlock()
	}
	out := api.Session{ID: state.ID, CameraID: camera, StreamID: stream, State: state.State}
	if err != nil {
		return out, safeError(err)
	}
	if state.Answer == nil {
		return out, cs.NewError(cs.CodeSignalingFailed, nil)
	}
	out.Playback = api.Playback{Protocol: "webrtc", Answer: api.SDPAnswer{Type: "answer", SDP: state.Answer.SDP}}
	return out, nil
}

func (s *CameraService) beginSourceChange(camera cs.CameraID) (func(), error) {
	return s.fenceCameraSource(camera, false)
}

// Retirement leaves any unconfirmed Stop in place for surviving device aliases.
func (s *CameraService) beginCameraRetirement(camera cs.CameraID) (func(), error) {
	return s.fenceCameraSource(camera, true)
}

// fenceCameraSource serializes playback admission and device work with a source mutation.
func (s *CameraService) fenceCameraSource(camera cs.CameraID, retiring bool) (func(), error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	device := s.catalogState.Load().deviceKeys[camera]
	if s.updating[camera] || s.admissions[camera] != 0 || s.deviceWorkInFlight(device) ||
		s.privacyBlocked[device] || (!retiring && s.uncertainMotion[device] != nil) {
		return nil, cs.NewError(cs.CodeCameraBusy, nil)
	}
	s.updating[camera] = true
	s.controlEdits[device] = true
	return func() {
		s.mu.Lock()
		delete(s.updating, camera)
		delete(s.controlEdits, device)
		s.mu.Unlock()
	}, nil
}
func (s *CameraService) CloseSession(ctx context.Context, id cs.SessionID) error {
	ctx = s.captureCatalog(ctx)
	s.mu.Lock()
	owner, known := s.owners[id]
	s.mu.Unlock()
	if !known {
		return denied()
	}
	camera, stream, err := s.core.SessionBinding(id)
	if err != nil {
		return denied()
	}
	// A removal closes every session before its camera leaves the catalog, so
	// the owner may still close its own; a revoked grant keeps the camera listed.
	_, listed := s.snapshot(ctx).cameras[camera]
	viewer := owner == principal(ctx) && (!listed || s.allowed(ctx, camera, stream, view))
	operator := s.allowed(ctx, camera, stream, reconnect)
	if !viewer && !operator {
		return denied()
	}
	return safeError(s.core.CloseSession(ctx, id))
}

// DiagnoseResult preserves diagnostic failure through outcome-aware dispatch.
// Unknown checks are not passed checks, even when no operational failure is known.
type DiagnoseResult struct{ api.DiagnoseResponse }

func (r DiagnoseResult) CommandResultFailure() error {
	for _, stream := range r.Streams {
		for _, check := range stream.Checks {
			if check.State == api.CheckFailed {
				if check.Error != nil {
					return cs.NewError(check.Error.Code, nil)
				}
				return cs.NewError(cs.CodeSourceUnavailable, nil)
			}
		}
	}
	return nil
}
func (s *CameraService) Diagnose(ctx context.Context, id cs.CameraID, stream cs.StreamID) (DiagnoseResult, error) {
	ctx = s.captureCatalog(ctx)
	out := DiagnoseResult{api.DiagnoseResponse{CameraID: id, Streams: []api.StreamDiagnosis{}}}
	item, ok := s.snapshot(ctx).cameras[id]
	if !ok {
		return out, denied()
	}
	selected := []cs.Stream{}
	for _, profile := range item.Streams {
		if stream == "" || profile.ID == stream {
			selected = append(selected, profile)
		}
	}
	if len(selected) == 0 {
		return out, denied()
	}
	for _, profile := range selected {
		if _, err := s.require(ctx, id, profile.ID, diagnose); err != nil {
			return out, err
		}
	}
	ctx, cancel := context.WithTimeout(ctx, s.timeout)
	defer cancel()
	for _, profile := range selected {
		state, err := s.core.StreamStatus(ctx, item.Camera, profile.ID)
		out.Streams = append(out.Streams, api.StreamDiagnosis{StreamStatus: publicStatus(profile.ID, state, err), Capabilities: streamSummary(profile).Capabilities, Checks: diagnosticChecks(state, err)})
	}
	return out, nil
}
func diagnosticChecks(state cs.StreamState, err error) []api.DiagnosticCheck {
	checks := []api.DiagnosticCheck{{Name: "backend", State: api.CheckUnknown}, {Name: "source", State: api.CheckUnknown}, {Name: "media", State: api.CheckUnknown}}
	if err == nil && state.Fault != "" {
		err = cs.NewError(state.Fault, nil)
	}
	if err != nil {
		body := api.PublicError(err).Error
		index := 0
		if slices.Contains([]cs.ErrorCode{cs.CodeSourceUnavailable, cs.CodeAuthenticationFailed, cs.CodeCameraUnreachable,
			cs.CodeCredentialsMissing, cs.CodeStreamUnavailable}, body.Code) {
			index = 1
		}
		if body.Code == cs.CodeMediaFailed || body.Code == cs.CodeSignalingFailed {
			index = 2
		}
		checks[index].State, checks[index].Error = api.CheckFailed, &body
		return checks
	}
	if state.Upstream == cs.PresencePresent && !state.ObservedAt.IsZero() {
		checks[0].State = api.CheckPassed
	}
	if state.State == cs.StatePlaying && state.Upstream == cs.PresencePresent {
		checks[1].State, checks[2].State = api.CheckPassed, api.CheckPassed
	}
	return checks
}

func (s *CameraService) Reconnect(ctx context.Context, id cs.CameraID, stream cs.StreamID) (api.ReconnectResponse, error) {
	ctx = s.captureCatalog(ctx)
	out := api.ReconnectResponse{Affected: []api.StreamRef{}, ClosedSessions: []cs.SessionID{}}
	item, err := s.require(ctx, id, stream, reconnect)
	if err != nil {
		return out, err
	}
	key := item.Sources[stream]
	// Reset affects every alias of the source. Partial operator grants cannot
	// interrupt or reveal another alias's viewers.
	for _, alias := range s.snapshot(ctx).aliases[key] {
		if _, err = s.require(ctx, alias.CameraID, alias.StreamID, reconnect); err != nil {
			return out, err
		}
	}
	out.Affected = append(out.Affected, s.snapshot(ctx).aliases[key]...)
	ctx, cancel := context.WithTimeout(ctx, s.timeout)
	defer cancel()
	ids, err := s.core.ResetSource(ctx, key)
	if cs.DescribeError(err).Code == cs.CodeNotFound {
		return out, nil
	} // no admitted source exists; no acquisition is triggered
	if err != nil {
		return out, safeError(err)
	}
	out.ClosedSessions = append(out.ClosedSessions, ids...)
	slices.Sort(out.ClosedSessions)
	return out, nil
}
func safeError(err error) error {
	if err == nil {
		return nil
	}
	// Preserve standard cancellation inspection without retaining raw causes.
	var cause error
	if errors.Is(err, context.Canceled) {
		cause = context.Canceled
	} else if errors.Is(err, context.DeadlineExceeded) {
		cause = context.DeadlineExceeded
	}
	return cs.NewError(cs.DescribeError(err).Code, cause)
}

// RegisterClips is called by the host before request admission.
func (s *CameraService) RegisterClips(clips *ClipService) { s.clips = clips }
