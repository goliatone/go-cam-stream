package viewer

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"sync"
	"sync/atomic"
	"time"

	"github.com/goliatone/go-cam-stream/config"
	"github.com/goliatone/go-cam-stream/data/api"
	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
)

const (
	privacyPollInterval = 10 * time.Second
	privacyProbeTimeout = 12 * time.Second
	privacyOffValidity  = privacyPollInterval + privacyProbeTimeout + time.Second
	privacyUnresolved   = "unresolved"
)

type PrivacyBinding struct {
	Config config.TapoPrivacy
	Driver PrivacyDriver
}

type privacyIntent struct {
	api.PrivacyOperation
	Actor      string `json:"actor"`
	Expected   uint64 `json:"expected_revision"`
	Epoch      string `json:"runtime_epoch"`
	Generation uint64 `json:"catalog_generation"`
}

type privacyRecord struct {
	Stamp    string              `json:"binding"`
	Revision uint64              `json:"revision"`
	Phase    config.PrivacyPhase `json:"phase"`
	Intent   *privacyIntent      `json:"intent,omitempty"`
}

type privacyEntry struct {
	PrivacyBinding
	gate     sync.Mutex
	probe    *privacyProbe // guarded by gate
	last     atomic.Pointer[privacyRecord]
	offUntil time.Time // guarded by viewer.mu, independently of the provider and store
}

type privacyProbe struct {
	cancel context.CancelFunc
	done   chan struct{}
}

// PrivacyService coordinates readback, operation receipts and the shared
// per-device media fence. Each device serializes its polls and explicit writes.
type PrivacyService struct {
	viewer  *CameraService
	entries map[cs.CameraID]*privacyEntry
	store   ManagedStateRepository
	storeMu sync.Mutex
	done    chan struct{}
}

func NewPrivacyService(viewer *CameraService, bindings []PrivacyBinding) (*PrivacyService, error) {
	if viewer == nil || viewer.privacy != nil {
		return nil, invalid()
	}
	s := &PrivacyService{viewer: viewer, entries: make(map[cs.CameraID]*privacyEntry, len(bindings))}
	for _, binding := range bindings {
		id := binding.Config.CameraID
		if !config.ValidID(string(id)) || binding.Driver == nil || s.entries[id] != nil {
			return nil, invalid()
		}
		entry := &privacyEntry{PrivacyBinding: binding}
		entry.last.Store(&privacyRecord{Phase: config.PrivacyUnknown})
		s.entries[id] = entry
	}
	viewer.privacy = s
	s.fenceChangedBindings(nil, viewer.catalogState.Load())
	return s, nil
}

// Open runs before the listener opens. Stored observations never restore an
// open gate. Only an authenticated read from the current binding can do that.
func (s *PrivacyService) Open(ctx context.Context, directory, installation string) error {
	store, err := OpenPrivateState(ctx, directory, installation)
	if err != nil {
		return err
	}
	state, err := store.Load(ctx)
	if err != nil {
		_ = store.Close()
		return err
	}
	records, err := decodePrivacyRecords(state)
	if err != nil {
		_ = store.Close()
		return err
	}
	s.store = store
	for id, entry := range s.entries {
		record := records[id]
		record.Phase = config.PrivacyUnknown
		entry.last.Store(&record)
	}
	return nil
}

func (s *PrivacyService) Start(ctx context.Context) {
	if s.store == nil || s.done != nil || ctx.Err() != nil {
		return
	}
	s.done = make(chan struct{})
	go func() {
		defer close(s.done)
		var workers sync.WaitGroup
		for _, entry := range s.entries {
			workers.Go(func() { s.expireOff(ctx, entry) })
			workers.Go(func() {
				for ctx.Err() == nil {
					s.poll(ctx, entry)
					timer := time.NewTimer(privacyPollInterval)
					select {
					case <-ctx.Done():
						timer.Stop()
						return
					case <-timer.C:
					}
				}
			})
		}
		workers.Wait()
	}()
}

func (s *PrivacyService) Close(ctx context.Context) error {
	if s.done != nil {
		select {
		case <-s.done:
		case <-ctx.Done():
			return cs.NewError(cs.CodeCleanupIncomplete, nil)
		}
	}
	if s.store != nil {
		return s.store.Close()
	}
	return nil
}

func (s *PrivacyService) target(state *catalogSnapshot, entry *privacyEntry) (config.ControlDeviceKey, string) {
	cfg := entry.Config
	camera := state.cameras[cfg.CameraID]
	key, source := state.deviceKeys[cfg.CameraID], camera.Sources[cfg.StreamID]
	if key == "" || source == "" || state.ambiguousControls[cfg.CameraID] ||
		camera.Camera.PhysicalID != cfg.PhysicalID || camera.PlaybackAddress().Host != cfg.Address {
		return "", ""
	}
	for id := range s.entries {
		if id != cfg.CameraID && state.deviceKeys[id] == key {
			return "", ""
		}
	}
	hash := sha256.Sum256([]byte(cfg.Identity + "\x00" + cfg.Address + "\x00" + cfg.OwnerPassword + "\x00" + string(source) + "\x00" + string(key)))
	return key, hex.EncodeToString(hash[:])
}

// fenceChangedBindings runs under viewer.mu during publication (and in the
// constructor before serving). Unmatched bindings remain fail-closed.
func (s *PrivacyService) fenceChangedBindings(old, next *catalogSnapshot) {
	for id, entry := range s.entries {
		key := next.deviceKeys[id]
		if key == "" {
			continue
		}
		_, stamp := s.target(next, entry)
		if old != nil && old.deviceKeys[id] == key {
			_, previous := s.target(old, entry)
			if stamp == previous {
				continue
			}
		}
		s.viewer.privacyBlocked[key] = true
		entry.offUntil = time.Time{}
		for work := range s.viewer.activeWork {
			if work.device == key || work.alternate == key {
				work.cancel()
			}
		}
	}
}

func (s *PrivacyService) authorized(state *catalogSnapshot, id cs.CameraID, login string) bool {
	entry := s.entries[id]
	camera := state.cameras[id]
	return entry != nil && state.managers[login] && (camera.ManagedOwner == "" || camera.ManagedOwner == login) &&
		state.access[login][scope{id, entry.Config.StreamID}].view
}

func (s *PrivacyService) catalogStatus(state *catalogSnapshot, id cs.CameraID, login string) (api.PrivacyPhase, bool) {
	s.viewer.mu.Lock()
	defer s.viewer.mu.Unlock()
	key := state.deviceKeys[id]
	for bound, entry := range s.entries {
		if key == "" || state.deviceKeys[bound] != key {
			continue
		}
		_, stamp := s.target(state, entry)
		record := entry.last.Load()
		phase := s.projectPhase(key, stamp, *record)
		return phase, bound == id && stamp != "" && record.Stamp == stamp && s.authorized(state, id, login)
	}
	return "", false
}

func (s *PrivacyService) Settings(ctx context.Context, id cs.CameraID) (api.DevicePrivacySettings, error) {
	s.viewer.mu.Lock()
	defer s.viewer.mu.Unlock()
	state := s.viewer.catalogState.Load()
	login := principal(ctx)
	if !s.authorized(state, id, login) {
		return api.DevicePrivacySettings{}, denied()
	}
	entry := s.entries[id]
	record := entry.last.Load()
	key, stamp := s.target(state, entry)
	phase := s.projectPhase(key, stamp, *record)
	out := api.DevicePrivacySettings{State: phase, Revision: record.Revision, CatalogRevision: state.revision}
	if record.Intent != nil && record.Intent.Actor == login {
		operation := record.Intent.PrivacyOperation
		out.Operation = &operation
	}
	return out, nil
}

func (s *PrivacyService) projectPhase(key config.ControlDeviceKey, stamp string, record privacyRecord) api.PrivacyPhase {
	if stamp == "" || record.Stamp != stamp || (record.Phase == config.PrivacyOff && s.viewer.privacyBlocked[key]) {
		return api.PrivacyUnknown
	}
	return api.PrivacyPhase(record.Phase)
}

func (s *PrivacyService) Set(ctx context.Context, id cs.CameraID, req api.SetDevicePrivacyRequest) (api.DevicePrivacySettings, error) {
	if err := validatePrivacyRequest(req); err != nil {
		return api.DevicePrivacySettings{}, err
	}
	state := s.viewer.catalogState.Load()
	login := principal(ctx)
	if !s.authorized(state, id, login) {
		return api.DevicePrivacySettings{}, denied()
	}
	entry := s.entries[id]
	_, stamp := s.target(state, entry)
	if stamp == "" {
		return api.DevicePrivacySettings{}, cs.NewError(cs.CodeUnsupported, nil)
	}
	if s.store == nil {
		return api.DevicePrivacySettings{}, storageFailure()
	}
	if !entry.gate.TryLock() {
		return api.DevicePrivacySettings{}, cs.NewError(cs.CodeCameraBusy, nil)
	}
	defer entry.gate.Unlock()
	record, err := s.record(ctx, id)
	if err != nil {
		return api.DevicePrivacySettings{}, err
	}
	if op := record.Intent; op != nil && op.Key == req.OperationKey {
		if record.Stamp != stamp || op.Actor != login || op.Enabled != *req.Enabled || op.Expected != req.ExpectedRevision || op.Epoch != req.RuntimeEpoch || op.Generation != req.CatalogRevision.Generation {
			return api.DevicePrivacySettings{}, cs.NewError(cs.CodeConflict, nil)
		}
		// Return the known result even if the original response or runtime was lost.
		result, err := s.Settings(ctx, id)
		if err == nil {
			operation := op.PrivacyOperation
			result.Operation, result.Revision = &operation, record.Revision
		}
		return result, err
	}
	if state.revision != req.CatalogRevision || record.Revision != req.ExpectedRevision {
		return api.DevicePrivacySettings{}, api.ManagementFailure(api.CodeCatalogConflict)
	}
	if record.Stamp != stamp {
		return api.DevicePrivacySettings{}, cs.NewError(cs.CodeUnsupported, nil)
	}
	if record.Intent != nil && record.Intent.Outcome == privacyUnresolved {
		return api.DevicePrivacySettings{}, api.ManagementFailure(api.CodeOperationInProgress)
	}
	probe := entry.probe
	if probe != nil {
		// The action takes priority while a read is in flight. Discard its
		// result and let the privacy fence drain media without waiting for it.
		entry.probe = nil
		probe.cancel()
	}

	err = s.viewer.resolveDevicePrivacy(ctx, id, req.Enabled, entry.Driver, func(ctx context.Context, phase config.PrivacyPhase) error {
		next := record
		if phase == config.PrivacyPending {
			if s.viewer.CatalogRevision() != req.CatalogRevision {
				return api.ManagementFailure(api.CodeCatalogConflict)
			}
			next.Stamp = stamp
			next.Intent = &privacyIntent{PrivacyOperation: api.PrivacyOperation{Key: req.OperationKey, Enabled: *req.Enabled, Outcome: privacyUnresolved},
				Actor: login, Expected: req.ExpectedRevision, Epoch: req.RuntimeEpoch, Generation: req.CatalogRevision.Generation}
		}
		next = observePrivacy(next, phase)
		observed := time.Now()
		if err := s.save(ctx, id, next); err != nil {
			return err
		}
		if phase == config.PrivacyOff {
			s.viewer.mu.Lock()
			entry.offUntil = observed.Add(privacyOffValidity)
			s.viewer.mu.Unlock()
		}
		record = next
		entry.last.Store(&next)
		if phase == config.PrivacyPending && probe != nil {
			select {
			case <-probe.done:
			case <-ctx.Done():
				return ctx.Err()
			}
		}
		return nil
	})
	if err != nil && cs.DescribeError(err).Code != cs.CodeConflict {
		return api.DevicePrivacySettings{}, err
	}
	// A mismatch is a completed, explicitly not-applied device operation.
	return s.Settings(ctx, id)
}

func observePrivacy(record privacyRecord, phase config.PrivacyPhase) privacyRecord {
	record.Revision++
	record.Phase = phase
	if record.Intent != nil && record.Intent.Outcome == privacyUnresolved && (phase == config.PrivacyOff || phase == config.PrivacyOn) {
		intent := *record.Intent
		intent.Outcome = "not_applied"
		if (phase == config.PrivacyOn) == intent.Enabled {
			intent.Outcome = "applied"
		}
		record.Intent = &intent
	}
	return record
}

func (s *PrivacyService) poll(ctx context.Context, entry *privacyEntry) {
	if !entry.gate.TryLock() {
		return
	}
	defer entry.gate.Unlock()
	id := entry.Config.CameraID
	state := s.viewer.catalogState.Load()
	key := state.deviceKeys[id]
	if key == "" {
		return
	}
	_, stamp := s.target(state, entry)
	phase := config.PrivacyUnknown
	var err error
	if stamp != "" {
		probeCtx, cancel := context.WithTimeout(ctx, privacyProbeTimeout)
		probe := &privacyProbe{cancel: cancel, done: make(chan struct{})}
		entry.probe = probe
		entry.gate.Unlock()
		phase, err = entry.Driver.ReadPrivacy(probeCtx)
		cancel()
		close(probe.done)
		entry.gate.Lock()
		if entry.probe != probe {
			return
		}
		entry.probe = nil
	}
	if ctx.Err() != nil {
		return
	}
	if err != nil || phase != config.PrivacyOff && phase != config.PrivacyOn {
		phase = config.PrivacyUnknown
	}
	observed := time.Now()

	s.viewer.mu.Lock()
	state = s.viewer.catalogState.Load()
	_, currentStamp := s.target(state, entry)
	if state.deviceKeys[id] != key || currentStamp != stamp || s.viewer.privacyChanging[key] {
		s.viewer.mu.Unlock()
		return
	}
	fenced := s.viewer.privacyBlocked[key] || phase != config.PrivacyOff
	var workers []*deviceWork
	if fenced {
		workers = s.viewer.fencePrivacyLocked(key)
	}
	s.viewer.mu.Unlock()
	if fenced {
		defer func() {
			s.viewer.mu.Lock()
			delete(s.viewer.privacyChanging, key)
			s.viewer.mu.Unlock()
		}()
		cleanup, finish := context.WithTimeout(context.WithoutCancel(ctx), s.viewer.timeout)
		defer finish()
		if err = s.viewer.drainPrivateDevice(cleanup, key, workers); err != nil {
			return
		}
	}
	if stamp == "" {
		return
	}

	record, err := s.record(ctx, id)
	if err != nil {
		return
	}
	if record.Stamp != stamp {
		// Never resolve an original device write from a different binding.
		if record.Intent != nil && record.Intent.Outcome == privacyUnresolved || phase == config.PrivacyUnknown {
			return
		}
		record.Stamp = stamp
	}
	if record.Phase != phase || record.Revision == 0 || entry.last.Load().Stamp != stamp {
		record = observePrivacy(record, phase)
		if err = s.save(ctx, id, record); err != nil {
			return
		}
	}
	entry.last.Store(&record)
	if phase == config.PrivacyOff {
		s.viewer.mu.Lock()
		if current, currentStamp := s.target(s.viewer.catalogState.Load(), entry); current == key && currentStamp == stamp &&
			(fenced || !s.viewer.privacyChanging[key]) && time.Since(observed) < privacyOffValidity {
			delete(s.viewer.privacyBlocked, key)
			entry.offUntil = observed.Add(privacyOffValidity)
		}
		s.viewer.mu.Unlock()
	}
}

// A hung or delayed probe cannot extend the previously verified off window.
func (s *PrivacyService) expireOff(ctx context.Context, entry *privacyEntry) {
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case now := <-ticker.C:
			s.viewer.mu.Lock()
			key := s.viewer.catalogState.Load().deviceKeys[entry.Config.CameraID]
			if key == "" || entry.offUntil.IsZero() || now.Before(entry.offUntil) || s.viewer.privacyBlocked[key] {
				s.viewer.mu.Unlock()
				continue
			}
			entry.offUntil = time.Time{}
			workers := s.viewer.fencePrivacyLocked(key)
			s.viewer.mu.Unlock()
			cleanup, finish := context.WithTimeout(context.WithoutCancel(ctx), s.viewer.timeout)
			_ = s.viewer.drainPrivateDevice(cleanup, key, workers)
			finish()
			s.viewer.mu.Lock()
			delete(s.viewer.privacyChanging, key)
			s.viewer.mu.Unlock()
		}
	}
}
