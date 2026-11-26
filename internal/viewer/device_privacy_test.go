//go:build linux || darwin

package viewer

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/goliatone/go-cam-stream/config"
	"github.com/goliatone/go-cam-stream/data/api"
	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
	"github.com/goliatone/go-cam-stream/pkg/camstream/strategies/ec70"
)

type privacyFixtureDriver struct {
	phase     config.PrivacyPhase
	writes    int
	uncertain bool
}

func (d *privacyFixtureDriver) ReadPrivacy(context.Context) (config.PrivacyPhase, error) {
	if d.uncertain {
		return "", context.DeadlineExceeded
	}
	return d.phase, nil
}

func (d *privacyFixtureDriver) SetPrivacy(_ context.Context, on bool) error {
	d.writes++
	d.phase = config.PrivacyOff
	if on {
		d.phase = config.PrivacyOn
	}
	if d.uncertain {
		return context.DeadlineExceeded
	}
	return nil
}

type privacyFixtureBackend struct {
	mu       sync.Mutex
	sessions map[cs.SessionID]cs.SessionState
	block    chan struct{}
}

func (b *privacyFixtureBackend) EnsureStream(ctx context.Context, source cs.StreamSpec) (cs.StreamState, error) {
	return b.StreamStatus(ctx, source.Key)
}
func (b *privacyFixtureBackend) RemoveStream(context.Context, cs.SourceKey) error { return nil }
func (b *privacyFixtureBackend) StreamStatus(_ context.Context, key cs.SourceKey) (cs.StreamState, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	state := cs.StreamState{Key: key, State: cs.StateIdle, Upstream: cs.PresenceAbsent, ObservedAt: time.Now()}
	count := 0
	for _, session := range b.sessions {
		if session.SourceKey == key && session.Resources == cs.PresencePresent {
			count++
		}
	}
	if count > 0 {
		state.State, state.Upstream = cs.StatePlaying, cs.PresencePresent
	}
	state.ActiveSessions = &count
	return state, nil
}
func (b *privacyFixtureBackend) CreateSession(ctx context.Context, spec cs.SessionSpec) (cs.SessionState, error) {
	b.mu.Lock()
	out := cs.SessionState{ID: spec.ID, SourceKey: spec.SourceKey, State: cs.StatePlaying, Resources: cs.PresencePresent, ObservedAt: time.Now()}
	b.sessions[spec.ID] = out
	block := b.block
	b.block = nil
	b.mu.Unlock()
	if block != nil {
		close(block)
		<-ctx.Done()
		return out, ctx.Err()
	}
	out.Answer = &cs.Answer{SDP: "v=0\r\n"}
	return out, nil
}
func (b *privacyFixtureBackend) SessionStatus(_ context.Context, id cs.SessionID) (cs.SessionState, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.sessions[id], nil
}
func (b *privacyFixtureBackend) CloseSession(_ context.Context, id cs.SessionID) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	delete(b.sessions, id)
	return nil
}
func (b *privacyFixtureBackend) ResetSource(_ context.Context, key cs.SourceKey) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	for id, session := range b.sessions {
		if session.SourceKey == key {
			delete(b.sessions, id)
		}
	}
	return nil
}

func TestPrivacyFencesAliasPlaybackAndWorkersUntilAuthoritativeReadback(t *testing.T) {
	ctx, cancel := context.WithTimeout(WithPrincipal(context.Background(), "operator"), 8*time.Second)
	defer cancel()
	raw, err := config.Load(ctx, "../../config/config.example.yaml")
	if err != nil {
		t.Fatal(err)
	}
	raw.Cameras = raw.Cameras[:2]
	alias := raw.Cameras[0]
	alias.ID = "alias"
	raw.Cameras = append(raw.Cameras, alias)
	raw.Access = []config.Access{{Login: "operator"}}
	for _, id := range []cs.CameraID{"room1", "alias", "room2"} {
		raw.Access[0].Grants = append(raw.Access[0].Grants, config.Grant{CameraID: id, Streams: []cs.StreamID{"default"}, View: true})
	}
	catalog, err := config.Prepare(ctx, raw, config.EC70Provider())
	if err != nil {
		t.Fatal(err)
	}
	catalog.Cameras[0].Privacy = config.PrivacyOff
	catalog.Cameras[0].ManagedOwner = "operator"
	actions := []config.CameraAction{config.ActionTalk, config.ActionMove, config.ActionCaptureClips, config.ActionReadAlerts}
	for _, i := range []int{0, 2} {
		catalog.Cameras[i].Actions = make(config.ActionGrants)
		for _, action := range actions {
			catalog.Cameras[i].Actions[action] = []string{"operator"}
		}
	}
	newHost := func(catalog config.Catalog) (*CameraService, *privacyFixtureBackend) {
		backend := &privacyFixtureBackend{sessions: make(map[cs.SessionID]cs.SessionState)}
		core, err := cs.NewService(backend, cs.ServiceOptions{}, ec70.Strategy{})
		if err != nil {
			t.Fatal(err)
		}
		if err = core.Start(context.Background()); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			cleanup, cancel := context.WithTimeout(context.Background(), time.Second)
			defer cancel()
			if err := core.Close(cleanup); err != nil {
				t.Error(err)
			}
		})
		host, err := NewCameraService(core, catalog, 2*time.Second)
		if err != nil {
			t.Fatal(err)
		}
		if err := host.PublishCatalog(catalog, api.CatalogRevision{RuntimeEpoch: "epoch", Generation: 1}, []string{"operator"}, nil); err != nil {
			t.Fatal(err)
		}
		return host, backend
	}
	host, backend := newHost(catalog)
	offer := api.CreateSessionRequest{Offer: api.SDPOffer{Type: "offer", SDP: "v=0\r\n"}}
	requireCode := func(err error, code cs.ErrorCode) {
		t.Helper()
		if cs.DescribeError(err).Code != code {
			t.Fatalf("got %v, expected %s", err, code)
		}
	}
	cam, other := cs.CameraID("room1"), cs.CameraID("room2")
	_, err = host.CreateSession(ctx, "alias", "default", offer)
	requireCode(err, cs.CodeAccessDenied)

	path := managedTestDir(t)
	store := openTestStore(t, path)
	var phases []config.PrivacyPhase
	persist := func(ctx context.Context, phase config.PrivacyPhase) error {
		prior := uint64(len(phases))
		payload, err := json.Marshal(ManagedPrivacy{Phase: phase, Revision: "binding", Actor: "operator", OperationKey: "fixture"})
		if err != nil {
			return err
		}
		outcome, err := store.Commit(ctx, prior, ManagedState{Revision: prior + 1, CommitID: randomManagementID(), Payload: payload})
		if outcome != CommitDurable || err != nil {
			return errors.New("fixture phase did not persist")
		}
		phases = append(phases, phase)
		return nil
	}
	driver := &privacyFixtureDriver{phase: config.PrivacyOff}
	if err := host.resolveDevicePrivacy(ctx, cam, nil, driver, persist); err != nil {
		t.Fatal(err)
	}
	active, err := host.CreateSession(ctx, cam, "default", offer)
	requireCode(err, "")
	independent, err := host.CreateSession(ctx, other, "default", offer)
	requireCode(err, "")

	started, stopped := make(chan struct{}, len(actions)), make(chan struct{}, len(actions))
	release := make(chan struct{})
	done := make(chan error, len(actions))
	for i, action := range actions {
		id := cam
		if i%2 == 1 {
			id = "alias"
		}
		go func() {
			done <- host.runDeviceWork(ctx, api.StreamRef{CameraID: id, StreamID: "default"}, action, func(ctx context.Context) error {
				started <- struct{}{}
				<-ctx.Done()
				stopped <- struct{}{}
				<-release
				return ctx.Err()
			})
		}()
	}
	wait := func(ch <-chan struct{}) {
		t.Helper()
		select {
		case <-ch:
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		}
	}
	for range actions {
		wait(started)
	}
	negotiating := make(chan struct{})
	backend.mu.Lock()
	backend.block = negotiating
	backend.mu.Unlock()
	admitted := make(chan error, 1)
	go func() {
		_, err := host.CreateSession(ctx, "alias", "default", offer)
		admitted <- err
	}()
	wait(negotiating)
	turnOn := true
	driver.uncertain = true
	activation := make(chan error, 1)
	go func() { activation <- host.resolveDevicePrivacy(ctx, cam, &turnOn, driver, persist) }()
	for range actions {
		wait(stopped)
	}
	_, err = host.CreateSession(ctx, "alias", "default", offer)
	requireCode(err, cs.CodeAccessDenied)
	never := func(context.Context) error { t.Error("fenced worker ran"); return nil }
	requireCode(host.runDeviceWork(ctx, api.StreamRef{CameraID: "alias", StreamID: "default"}, config.ActionTalk, never), cs.CodeAccessDenied)
	close(release)
	for range actions {
		requireCode(<-done, cs.CodeCanceled)
	}
	requireCode(<-admitted, cs.CodeCanceled)
	requireCode(<-activation, cs.CodeCameraUnreachable)
	if driver.writes != 1 || !slices.Equal(phases, []config.PrivacyPhase{config.PrivacyOff, config.PrivacyPending, config.PrivacyUnknown}) {
		t.Fatalf("write and readback phases: %d %v", driver.writes, phases)
	}
	backend.mu.Lock()
	_, privateStillActive := backend.sessions[active.ID]
	_, otherStillActive := backend.sessions[independent.ID]
	backend.mu.Unlock()
	if privateStillActive || !otherStillActive {
		t.Fatal("privacy did not isolate the physical camera's playback")
	}

	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
	store = openTestStore(t, path)
	saved, err := store.Load(ctx)
	if err != nil {
		t.Fatal(err)
	}
	var privacy ManagedPrivacy
	if err := json.Unmarshal(saved.Payload, &privacy); err != nil || privacy.Phase != config.PrivacyUnknown {
		t.Fatalf("read persisted state: %v %v", privacy, err)
	}
	catalog.Cameras[0].Privacy = privacy.Phase
	restarted, restartedBackend := newHost(catalog)
	_, err = restarted.CreateSession(ctx, "alias", "default", offer)
	requireCode(err, cs.CodeAccessDenied)
	driver.uncertain = false
	requireCode(restarted.resolveDevicePrivacy(ctx, cam, nil, driver, persist), "")
	_, err = restarted.CreateSession(ctx, "alias", "default", offer)
	requireCode(err, cs.CodeAccessDenied)
	driver.phase = config.PrivacyOff
	requireCode(restarted.resolveDevicePrivacy(ctx, cam, nil, driver, persist), "")
	restored, err := restarted.CreateSession(ctx, "alias", "default", offer)
	requireCode(err, "")

	ref := api.StreamRef{CameraID: cam, StreamID: "default"}
	go func() {
		done <- restarted.runDeviceWork(ctx, ref, config.ActionMove, func(ctx context.Context) error {
			started <- struct{}{}
			<-ctx.Done()
			return ctx.Err()
		})
	}()
	wait(started)
	catalog.Cameras[0].Actions = catalog.Cameras[0].Actions.Clone()
	delete(catalog.Cameras[0].Actions, config.ActionMove)
	if err := restarted.publishCatalog(catalog, api.CatalogRevision{RuntimeEpoch: "epoch", Generation: 2}, []string{"operator"}, catalogChange{camera: cam, movement: true}, nil); err != nil {
		t.Fatal(err)
	}
	requireCode(<-done, cs.CodeCanceled)
	requireCode(restarted.runDeviceWork(ctx, ref, config.ActionMove, never), cs.CodeAccessDenied)

	// A worker can miss the deadline independently of the media backend.
	// Pending must stop existing media and refuse the remote mutation.
	stalled := make(chan struct{})
	stallFinished := make(chan error, 1)
	go func() {
		stallFinished <- restarted.runDeviceWork(ctx, ref, config.ActionTalk, func(ctx context.Context) error {
			started <- struct{}{}
			<-ctx.Done()
			<-stalled
			return ctx.Err()
		})
	}()
	wait(started)
	writes := driver.writes
	incomplete := restarted.resolveDevicePrivacy(ctx, cam, &turnOn, driver, persist)
	close(stalled)
	requireCode(<-stallFinished, cs.CodeCanceled)
	requireCode(incomplete, cs.CodeCleanupIncomplete)
	_, err = restarted.CreateSession(ctx, "alias", "default", offer)
	requireCode(err, cs.CodeAccessDenied)
	restartedBackend.mu.Lock()
	_, stillActive := restartedBackend.sessions[restored.ID]
	restartedBackend.mu.Unlock()
	if stillActive || driver.writes != writes || phases[len(phases)-1] != config.PrivacyPending {
		t.Fatal("slow worker kept existing media open or let the device write through")
	}
}
