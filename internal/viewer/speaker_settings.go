package viewer

import (
	"context"
	"encoding/json"
	"maps"
	"time"

	"github.com/goliatone/go-cam-stream/config"
	"github.com/goliatone/go-cam-stream/data/api"
	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
)

type speakerDraft struct {
	settingsRevision uint64
	public           api.SpeakerDraft
	camera           cs.CameraID
	login, stamp     string
	catalog          api.CatalogRevision
	running          bool
	cancel           context.CancelFunc
}

func (s *TalkService) Open(ctx context.Context, dir, installation string) error {
	store, err := OpenPrivateState(ctx, dir, installation)
	if err != nil {
		return err
	}
	state, err := store.Load(ctx)
	if err != nil {
		_ = store.Close()
		return err
	}
	enabled := map[cs.CameraID]string{}
	if state.Revision != 0 {
		if err = json.Unmarshal(state.Payload, &enabled); err != nil || enabled == nil || len(enabled) > 128 {
			_ = store.Close()
			return storageFailure()
		}
		for id, stamp := range enabled {
			if !config.ValidID(string(id)) || len(stamp) != 64 {
				_ = store.Close()
				return storageFailure()
			}
		}
	}
	s.viewer.mu.Lock()
	defer s.viewer.mu.Unlock()
	if s.closing {
		_ = store.Close()
		return storageFailure()
	}
	s.runtime, s.stop = context.WithCancel(ctx)
	s.store = store
	s.enabled = enabled
	s.settingsRevision = state.Revision
	return nil
}

func (s *TalkService) Close(ctx context.Context) error {
	s.viewer.mu.Lock()
	s.closing = true
	if s.stop != nil {
		s.stop()
	}
	for _, t := range s.sessions {
		t.cancel()
	}
	for _, d := range s.drafts {
		if d.cancel != nil {
			d.cancel()
		}
	}
	s.viewer.mu.Unlock()
	for {
		s.viewer.mu.Lock()
		busy := len(s.busy) != 0
		s.viewer.mu.Unlock()
		if !busy {
			break
		}
		select {
		case <-ctx.Done():
			return cs.NewError(cs.CodeCleanupIncomplete, nil)
		case <-time.After(20 * time.Millisecond):
		}
	}
	s.settingsMu.Lock()
	defer s.settingsMu.Unlock()
	if s.store == nil {
		return nil
	}
	err := s.store.Close()
	if err == nil {
		s.store = nil
	}
	return err
}

func (s *TalkService) speakerOwner(state *catalogSnapshot, camera cs.CameraID, login string) bool {
	item, ok := state.cameras[camera]
	if !ok || !state.managers[login] || (item.ManagedOwner != "" && item.ManagedOwner != login) {
		return false
	}
	binding := s.bindings[camera]
	if binding.Check != nil {
		return state.access[login][scope{camera, binding.Config.StreamID}].view
	}
	for _, stream := range item.Streams {
		if state.access[login][scope{camera, stream.ID}].view {
			return true
		}
	}
	return false
}

func (s *TalkService) Settings(ctx context.Context, camera cs.CameraID) (api.SpeakerSettings, error) {
	s.viewer.mu.Lock()
	defer s.viewer.mu.Unlock()
	state := s.viewer.catalogState.Load()
	if !s.speakerOwner(state, camera, principal(ctx)) {
		return api.SpeakerSettings{}, denied()
	}
	return s.settings(state, camera), nil
}

func (s *TalkService) settings(state *catalogSnapshot, camera cs.CameraID) api.SpeakerSettings {
	binding := s.bindings[camera]
	out := api.SpeakerSettings{State: api.FeatureUnconfigured, CatalogRevision: state.revision, Revision: s.settingsRevision}
	stamp := s.stamp(state, binding)
	switch {
	case binding.Check == nil:
	case s.runtime == nil || s.closing:
		out.State = api.FeatureTemporarilyUnavailable
	case stamp != "" && s.enabled[camera] == stamp:
		out.State, out.Enabled = api.FeatureVerified, true
	default:
		out.State = api.FeatureNeedsCheck
	}
	return out
}

func (s *TalkService) CreateDraft(ctx context.Context, camera cs.CameraID, revision api.CatalogRevision) (api.SpeakerDraft, error) {
	s.viewer.mu.Lock()
	defer s.viewer.mu.Unlock()
	state := s.viewer.catalogState.Load()
	login := principal(ctx)
	if !s.speakerOwner(state, camera, login) {
		return api.SpeakerDraft{}, denied()
	}
	stamp := s.stamp(state, s.bindings[camera])
	if stamp == "" {
		return api.SpeakerDraft{}, cs.NewError(cs.CodeUnsupported, nil)
	}
	if s.runtime == nil || s.closing {
		return api.SpeakerDraft{}, storageFailure()
	}
	if state.revision != revision {
		return api.SpeakerDraft{}, api.ManagementFailure(api.CodeCatalogConflict)
	}
	now := time.Now()
	for id, d := range s.drafts {
		if !d.running && !now.Before(d.public.ExpiresAt) {
			delete(s.drafts, id)
		}
	}
	if len(s.drafts) >= 128 {
		return api.SpeakerDraft{}, cs.NewError(cs.CodeCapacityExceeded, nil)
	}
	id := randomManagementID()
	if id == "" {
		return api.SpeakerDraft{}, cs.NewError(cs.CodeInternal, nil)
	}
	d := &speakerDraft{public: api.SpeakerDraft{ID: id, Revision: 1, ExpiresAt: now.Add(5 * time.Minute)}, camera: camera, login: login, stamp: stamp, catalog: revision, settingsRevision: s.settingsRevision}
	s.drafts[id] = d
	return d.public, nil
}

// draft is called with viewer.mu held.
func (s *TalkService) draft(ctx context.Context, camera cs.CameraID, id string, rev uint64) (*speakerDraft, error) {
	state := s.viewer.catalogState.Load()
	d := s.drafts[id]
	if d == nil || d.camera != camera || d.login != principal(ctx) || !s.speakerOwner(state, camera, d.login) {
		return nil, denied()
	}
	if !time.Now().Before(d.public.ExpiresAt) {
		return nil, api.ManagementFailure(api.CodeDraftExpired)
	}
	if d.catalog != state.revision || d.settingsRevision != s.settingsRevision || d.stamp != s.stamp(state, s.bindings[camera]) {
		return nil, api.ManagementFailure(api.CodeCatalogConflict)
	}
	if d.public.Revision != rev {
		return nil, cs.NewError(cs.CodeConflict, nil)
	}
	return d, nil
}

func (s *TalkService) VerifyDraft(ctx context.Context, camera cs.CameraID, id string, action api.SpeakerDraftAction, test bool) (api.SpeakerDraft, error) {
	s.viewer.mu.Lock()
	d, err := s.draft(ctx, camera, id, action.ExpectedRevision)
	if err != nil {
		s.viewer.mu.Unlock()
		return api.SpeakerDraft{}, err
	}
	if test && (!d.public.Checked || !action.Confirmed) {
		s.viewer.mu.Unlock()
		return api.SpeakerDraft{}, invalid()
	}
	state := s.viewer.catalogState.Load()
	key := state.deviceKeys[camera]
	if s.closing || s.runtime == nil || s.runtime.Err() != nil || s.viewer.privacyBlocked[key] {
		s.viewer.mu.Unlock()
		return api.SpeakerDraft{}, denied()
	}
	if d.running || s.busy[key] || s.saving[key] || s.viewer.motionBusy(key) || s.viewer.uncertainMotion[key] != nil || s.viewer.updating[camera] || len(s.busy) >= maxTalkWorkers {
		s.viewer.mu.Unlock()
		return api.SpeakerDraft{}, cs.NewError(cs.CodeCameraBusy, nil)
	}
	binding := s.bindings[camera]
	owned, finish := s.viewer.trackDeviceWork(s.runtime, key, "", func(next *catalogSnapshot) bool {
		return next.deviceKeys[camera] == key && next.revision == d.catalog &&
			s.speakerOwner(next, camera, d.login) && s.stamp(next, binding) == d.stamp
	})
	work, cancel := context.WithTimeout(owned, 12*time.Second)
	requestDone := context.AfterFunc(ctx, cancel)
	d.running, d.cancel, s.busy[key] = true, cancel, true
	d.public.Tested = false
	if !test {
		d.public.Checked = false
	}
	s.viewer.mu.Unlock()
	type result struct {
		draft api.SpeakerDraft
		err   error
	}
	out := make(chan result, 1)
	go func() {
		var link cs.TalkMedia
		var outcome error
		if test {
			link, outcome = s.testSignal(work, binding)
		} else {
			outcome = binding.Check(work)
		}
		if outcome == nil {
			outcome = work.Err()
		}
		s.drain(link)
		requestDone()
		cancel()
		finish()
		s.viewer.mu.Lock()
		defer s.viewer.mu.Unlock()
		delete(s.busy, key)
		d.running, d.cancel = false, nil
		checkState := s.viewer.catalogState.Load()
		if outcome == nil && (s.drafts[id] != d || checkState.revision != d.catalog || s.settingsRevision != d.settingsRevision || s.viewer.privacyBlocked[key]) {
			outcome = api.ManagementFailure(api.CodeCatalogConflict)
		}
		if outcome != nil {
			out <- result{err: outcome}
			return
		}
		d.public.Checked = true
		d.public.Tested = test
		d.public.Revision++
		out <- result{draft: d.public}
	}()
	select {
	case result := <-out:
		return result.draft, result.err
	case <-ctx.Done():
		return api.SpeakerDraft{}, ctx.Err()
	case <-time.After(15 * time.Second):
		return api.SpeakerDraft{}, cs.NewError(cs.CodeCleanupIncomplete, nil)
	}
}

func (s *TalkService) CancelDraft(ctx context.Context, camera cs.CameraID, id string, rev uint64) error {
	s.viewer.mu.Lock()
	defer s.viewer.mu.Unlock()
	// Cancellation remains available after a catalog or time change.
	d := s.drafts[id]
	if d == nil || d.camera != camera || d.login != principal(ctx) {
		return denied()
	}
	if d.public.Revision != rev {
		return cs.NewError(cs.CodeConflict, nil)
	}
	if d.cancel != nil {
		d.cancel()
	}
	delete(s.drafts, id)
	return nil
}

func (s *TalkService) SaveSpeaker(ctx context.Context, camera cs.CameraID, id string, action api.SpeakerDraftAction, revision api.CatalogRevision, expected uint64) (api.SpeakerSettings, error) {
	s.settingsMu.Lock()
	defer s.settingsMu.Unlock()
	s.viewer.mu.Lock()
	state := s.viewer.catalogState.Load()
	login := principal(ctx)
	if !s.speakerOwner(state, camera, login) {
		s.viewer.mu.Unlock()
		return api.SpeakerSettings{}, denied()
	}
	key := state.deviceKeys[camera]
	stamp := ""
	var d *speakerDraft
	if id != "" {
		var err error
		d, err = s.draft(ctx, camera, id, action.ExpectedRevision)
		if err != nil {
			s.viewer.mu.Unlock()
			return api.SpeakerSettings{}, err
		}
		if d.running || !d.public.Tested || !action.Confirmed {
			s.viewer.mu.Unlock()
			return api.SpeakerSettings{}, invalid()
		}
		revision = d.catalog
		expected = d.settingsRevision
		stamp = d.stamp
	}
	if state.revision != revision || expected != s.settingsRevision {
		s.viewer.mu.Unlock()
		return api.SpeakerSettings{}, api.ManagementFailure(api.CodeCatalogConflict)
	}
	if s.runtime == nil || s.closing || s.runtime.Err() != nil {
		s.viewer.mu.Unlock()
		return api.SpeakerSettings{}, storageFailure()
	}
	if key == "" || s.saving[key] || s.viewer.controlEdits[key] || s.viewer.updating[camera] || (stamp != "" && s.viewer.privacyBlocked[key]) {
		s.viewer.mu.Unlock()
		return api.SpeakerSettings{}, cs.NewError(cs.CodeCameraBusy, nil)
	}
	s.saving[key] = true
	defer func() { s.viewer.mu.Lock(); delete(s.saving, key); s.viewer.mu.Unlock() }()
	var waiting <-chan struct{}
	for _, session := range s.sessions {
		if session.key == key && session.retired.IsZero() {
			session.answer = ""
			session.cancel()
			waiting = session.done
			break
		}
	}
	if s.busy[key] && waiting == nil {
		s.viewer.mu.Unlock()
		return api.SpeakerSettings{}, cs.NewError(cs.CodeCameraBusy, nil)
	}
	s.viewer.mu.Unlock()
	if waiting != nil {
		if err := awaitTalk(ctx, waiting); err != nil {
			return api.SpeakerSettings{}, err
		}
	}
	s.viewer.publication.Lock()
	defer s.viewer.publication.Unlock()
	s.viewer.mu.Lock()
	defer s.viewer.mu.Unlock()
	state = s.viewer.catalogState.Load()
	if state.revision != revision || !s.speakerOwner(state, camera, login) || (d != nil && (s.drafts[id] != d ||
		!time.Now().Before(d.public.ExpiresAt) || s.viewer.privacyBlocked[key])) {
		return api.SpeakerSettings{}, api.ManagementFailure(api.CodeCatalogConflict)
	}
	next := maps.Clone(s.enabled)
	if stamp == "" {
		delete(next, camera)
	} else {
		next[camera] = stamp
	}
	if err := s.commitSpeaker(ctx, next); err != nil {
		return api.SpeakerSettings{}, err
	}
	s.enabled = next
	if d != nil {
		delete(s.drafts, id)
	}
	return s.settings(state, camera), nil
}

func (s *TalkService) commitSpeaker(ctx context.Context, next map[cs.CameraID]string) error {
	state, err := s.store.Load(ctx)
	if err != nil {
		return err
	}
	data, err := json.Marshal(next)
	if err != nil {
		return storageFailure()
	}
	id := randomManagementID()
	if id == "" {
		return cs.NewError(cs.CodeInternal, nil)
	}
	candidate := ManagedState{Revision: state.Revision + 1, CommitID: id, Payload: data}
	outcome, err := s.store.Commit(ctx, state.Revision, candidate)
	if outcome == CommitUnknown {
		barrier, cancel := context.WithTimeout(context.Background(), talkCleanup)
		defer cancel()
		resolved, _, recoverErr := s.store.Recover(barrier)
		if recoverErr == nil && resolved.CommitID == id {
			s.settingsRevision = resolved.Revision
			return nil
		}
		if recoverErr != nil {
			// Block speaker admission until a restart can establish durable state.
			s.enabled = map[cs.CameraID]string{}
			for _, existing := range s.sessions {
				existing.cancel()
			}
			s.closing = true
		}
	}
	if outcome == CommitDurable {
		s.settingsRevision = candidate.Revision
	}
	if outcome != CommitDurable && err == nil {
		return storageFailure()
	}
	return err
}
