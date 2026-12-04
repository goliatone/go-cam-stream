package viewer

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"net/netip"
	"slices"
	"sync"
	"time"

	"github.com/goliatone/go-cam-stream/config"
	"github.com/goliatone/go-cam-stream/data/api"
	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
	secrets "github.com/goliatone/go-secrets"
)

const (
	talkStartup    = 10 * time.Second
	talkLease      = 5 * time.Second
	talkHardLimit  = 30 * time.Second
	talkCleanup    = 3 * time.Second
	talkReceiptTTL = 10 * time.Minute
	maxTalkRecords = 512
	maxTalkWorkers = 4
)

type SpeakerBinding struct {
	Config config.TapoSpeaker
	Check  func(context.Context) error
}

type talkKey struct{ login, operation string }

type talkSession struct {
	id, login            string
	camera               cs.CameraID
	key                  config.ControlDeviceKey
	digest               [32]byte
	lease, hard, retired time.Time
	answer               string
	err                  error
	cancel               context.CancelFunc
	ready, done, changed chan struct{}
}

type TalkService struct {
	viewer           *CameraService
	backend          cs.TalkBackend
	resolver         SecretResolver
	bindings         map[cs.CameraID]SpeakerBinding
	runtime          context.Context
	stop             context.CancelFunc
	busy             map[config.ControlDeviceKey]bool
	sessions         map[string]*talkSession
	operations       map[talkKey]*talkSession
	enabled          map[cs.CameraID]string
	drafts           map[string]*speakerDraft
	saving           map[config.ControlDeviceKey]bool
	settingsMu       sync.Mutex
	settingsRevision uint64
	store            *PrivateStateStore
	closing          bool
}

func NewTalkService(viewer *CameraService, backend cs.TalkBackend, resolver SecretResolver, candidates []SpeakerBinding) (*TalkService, error) {
	if viewer == nil || backend == nil || resolver == nil {
		return nil, invalid()
	}
	s := &TalkService{viewer: viewer, backend: backend, resolver: resolver,
		bindings: make(map[cs.CameraID]SpeakerBinding, len(candidates)), busy: make(map[config.ControlDeviceKey]bool),
		sessions: make(map[string]*talkSession), operations: make(map[talkKey]*talkSession),
		enabled: make(map[cs.CameraID]string), drafts: make(map[string]*speakerDraft), saving: make(map[config.ControlDeviceKey]bool)}
	for _, binding := range candidates {
		if binding.Check == nil || s.bindings[binding.Config.CameraID].Check != nil {
			return nil, invalid()
		}
		binding.Config.Talk = slices.Clone(binding.Config.Talk)
		s.bindings[binding.Config.CameraID] = binding
	}
	viewer.talk = s
	return s, nil
}

// Binding stamps include the active catalog source and physical arbitration key.
// A connection edit invalidates saved proof even when the camera ID is reused.
func (s *TalkService) stamp(state *catalogSnapshot, binding SpeakerBinding) string {
	b := binding.Config
	camera := state.cameras[b.CameraID]
	source := camera.Sources[b.StreamID]
	key := state.deviceKeys[b.CameraID]
	if binding.Check == nil || source == "" || key == "" || state.ambiguousControls[b.CameraID] || camera.Camera.PhysicalID != b.PhysicalID || camera.PlaybackAddress().Host != b.Address {
		return ""
	}
	hash := sha256.Sum256([]byte(b.Identity + "\x00" + b.Address + "\x00" + b.OwnerPassword + "\x00" + string(source) + "\x00" + string(key)))
	return hex.EncodeToString(hash[:])
}

// allowed is evaluated under viewer.mu, including from catalogue work fences.
func (s *TalkService) allowed(state *catalogSnapshot, b SpeakerBinding, login string) bool {
	cfg := b.Config
	stamp := s.stamp(state, b)
	return stamp != "" && s.enabled[cfg.CameraID] == stamp && slices.Contains(cfg.Talk, login) &&
		state.access[login][scope{cfg.CameraID, cfg.StreamID}].view
}

func (s *TalkService) canTalk(state *catalogSnapshot, camera cs.CameraID, login string) bool {
	s.viewer.mu.Lock()
	defer s.viewer.mu.Unlock()
	return !s.closing && !s.viewer.privacyBlocked[state.deviceKeys[camera]] && s.allowed(state, s.bindings[camera], login)
}

func (s *TalkService) Start(ctx context.Context, camera cs.CameraID, request api.StartTalkRequest) (api.TalkSession, error) {
	if err := request.Validate(); err != nil {
		return api.TalkSession{}, err
	}
	if err := ctx.Err(); err != nil {
		return api.TalkSession{}, err
	}
	login := principal(ctx)
	binding := s.bindings[camera]
	now := time.Now()
	digest := sha256.Sum256([]byte(request.Offer.SDP))
	s.viewer.mu.Lock()
	state := s.viewer.catalogState.Load()
	key := state.deviceKeys[camera]
	if !s.allowed(state, binding, login) || s.viewer.privacyBlocked[key] {
		s.viewer.mu.Unlock()
		return api.TalkSession{}, denied()
	}
	if request.RuntimeEpoch != state.revision.RuntimeEpoch {
		s.viewer.mu.Unlock()
		return api.TalkSession{}, cs.NewError(cs.CodeConflict, nil)
	}
	op := talkKey{login, request.OperationKey}
	if old := s.operations[op]; old != nil {
		s.viewer.mu.Unlock()
		if old.camera != camera || old.digest != digest {
			return api.TalkSession{}, cs.NewError(cs.CodeConflict, nil)
		}
		return s.startResult(ctx, old)
	}
	if s.closing || s.runtime == nil || s.runtime.Err() != nil {
		s.viewer.mu.Unlock()
		return api.TalkSession{}, cs.NewError(cs.CodeBackendUnavailable, nil)
	}
	if s.busy[key] || s.saving[key] || s.viewer.motionBusy(key) || s.viewer.uncertainMotion[key] != nil || s.viewer.updating[camera] {
		s.viewer.mu.Unlock()
		return api.TalkSession{}, cs.NewError(cs.CodeCameraBusy, nil)
	}
	for key, old := range s.operations {
		if !old.retired.IsZero() && now.Sub(old.retired) >= talkReceiptTTL {
			delete(s.sessions, old.id)
			delete(s.operations, key)
		}
	}
	if len(s.busy) >= maxTalkWorkers || len(s.sessions) >= maxTalkRecords {
		s.viewer.mu.Unlock()
		return api.TalkSession{}, cs.NewError(cs.CodeCapacityExceeded, nil)
	}
	id := randomManagementID()
	if id == "" {
		s.viewer.mu.Unlock()
		return api.TalkSession{}, cs.NewError(cs.CodeInternal, nil)
	}
	hard := now.Add(talkHardLimit)
	parent, cancelDeadline := context.WithDeadline(s.runtime, hard)
	admitted, finish := s.viewer.trackDeviceWork(parent, key, "", func(next *catalogSnapshot) bool {
		return next.deviceKeys[camera] == key && s.allowed(next, binding, login)
	})
	sessionCtx, cancel := context.WithCancel(admitted)
	v := &talkSession{id: id, login: login, camera: camera, key: key, digest: digest, hard: hard, cancel: cancel,
		ready: make(chan struct{}), done: make(chan struct{}), changed: make(chan struct{}, 1)}
	s.sessions[id], s.operations[op], s.busy[key] = v, v, true
	s.viewer.mu.Unlock()
	go func() {
		defer cancelDeadline()
		s.run(sessionCtx, v, binding, request.Offer.SDP, finish)
	}()
	return s.startResult(ctx, v)
}

func (s *TalkService) startResult(ctx context.Context, v *talkSession) (api.TalkSession, error) {
	select {
	case <-v.ready:
	case <-ctx.Done():
		return api.TalkSession{}, ctx.Err()
	}
	s.viewer.mu.Lock()
	defer s.viewer.mu.Unlock()
	if v.err != nil {
		return api.TalkSession{}, v.err
	}
	if v.answer == "" || !time.Now().Before(v.lease) {
		return api.TalkSession{}, cs.NewError(cs.CodeConflict, nil)
	}
	if !s.canContinue(v) {
		return api.TalkSession{}, denied()
	}
	return api.TalkSession{ID: v.id, Answer: api.SDPAnswer{Type: "answer", SDP: v.answer}, ExpiresAt: v.lease, HardExpiresAt: v.hard}, nil
}

func (s *TalkService) canContinue(v *talkSession) bool {
	state := s.viewer.catalogState.Load()
	return state.deviceKeys[v.camera] == v.key && !s.viewer.privacyBlocked[v.key] && s.allowed(state, s.bindings[v.camera], v.login)
}

func (s *TalkService) open(ctx context.Context, binding SpeakerBinding, offer string) (cs.TalkMedia, string, error) {
	if err := binding.Check(ctx); err != nil {
		return nil, "", err
	}
	ref, err := secrets.ParseReference(binding.Config.OwnerPassword)
	if err != nil {
		return nil, "", invalid()
	}
	resolved, err := s.resolver.Resolve(ctx, ref)
	defer resolved.Destroy()
	if err != nil || resolved.Len() == 0 || resolved.Expired(time.Now()) {
		return nil, "", cs.NewError(cs.CodeAuthenticationFailed, nil)
	}
	addr, err := netip.ParseAddr(binding.Config.Address)
	if err != nil {
		return nil, "", invalid()
	}
	return s.backend.OpenTalk(ctx, addr, resolved.Bytes(), offer)
}

func (s *TalkService) run(ctx context.Context, v *talkSession, binding SpeakerBinding, offer string, finish func()) {
	setup, cancel := context.WithTimeout(ctx, talkStartup)
	link, answer, err := s.open(setup, binding, offer)
	if err == nil {
		err = setup.Err()
	}
	cancel()
	s.viewer.mu.Lock()
	if err == nil && (!s.canContinue(v) || ctx.Err() != nil) {
		err = denied()
	}
	if err == nil && (link == nil || answer == "") {
		err = cs.NewError(cs.CodeSignalingFailed, nil)
	}
	v.err = err
	if err == nil {
		v.answer = answer
		v.lease = minTime(time.Now().Add(talkLease), v.hard)
	}
	close(v.ready)
	s.viewer.mu.Unlock()
	if err == nil {
		s.wait(ctx, v, link)
	}
	s.viewer.mu.Lock()
	v.answer = ""
	s.viewer.mu.Unlock()
	s.drain(link)
	finish()
	s.viewer.mu.Lock()
	delete(s.busy, v.key)
	v.retired = time.Now()
	close(v.done)
	s.viewer.mu.Unlock()
}

func (s *TalkService) wait(ctx context.Context, v *talkSession, link cs.TalkMedia) {
	for {
		s.viewer.mu.Lock()
		remaining := time.Until(v.lease)
		s.viewer.mu.Unlock()
		if remaining <= 0 {
			return
		}
		timer := time.NewTimer(remaining)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-link.Done():
			timer.Stop()
			return
		case <-v.changed:
		case <-timer.C:
		}
		timer.Stop()
	}
}

// Drain retries only the already owned worker. A broken cleanup keeps the
// corresponding lease and fence occupied, even during host shutdown.
func (s *TalkService) drain(link cs.TalkMedia) {
	if link == nil {
		return
	}
	for {
		ctx, cancel := context.WithTimeout(context.Background(), talkCleanup)
		err := link.Stop(ctx)
		cancel()
		if err == nil {
			return
		}
		time.Sleep(250 * time.Millisecond)
	}
}

func (s *TalkService) Renew(ctx context.Context, camera cs.CameraID, id string) (api.TalkLease, error) {
	if err := ctx.Err(); err != nil {
		return api.TalkLease{}, err
	}
	s.viewer.mu.Lock()
	defer s.viewer.mu.Unlock()
	v := s.sessions[id]
	if v == nil || v.camera != camera || v.login != principal(ctx) || !s.canContinue(v) {
		return api.TalkLease{}, denied()
	}
	now := time.Now()
	if v.answer == "" || !now.Before(v.lease) {
		return api.TalkLease{}, cs.NewError(cs.CodeConflict, nil)
	}
	v.lease = minTime(now.Add(talkLease), v.hard)
	select {
	case v.changed <- struct{}{}:
	default:
	}
	return api.TalkLease{ExpiresAt: v.lease}, nil
}

func (s *TalkService) Stop(ctx context.Context, camera cs.CameraID, id string) error {
	s.viewer.mu.Lock()
	v := s.sessions[id]
	if v == nil || v.camera != camera || v.login != principal(ctx) {
		s.viewer.mu.Unlock()
		return denied()
	}
	v.answer = ""
	v.cancel()
	s.viewer.mu.Unlock()
	return awaitTalk(ctx, v.done)
}

func awaitTalk(ctx context.Context, done <-chan struct{}) error {
	timer := time.NewTimer(talkCleanup)
	defer timer.Stop()
	select {
	case <-done:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return cs.NewError(cs.CodeCleanupIncomplete, nil)
	}
}
