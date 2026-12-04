package viewer

import (
	"context"
	"fmt"
	"net/netip"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/goliatone/go-cam-stream/config"
	"github.com/goliatone/go-cam-stream/data/api"
	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
	"github.com/goliatone/go-secrets/providers/environment"
)

const talkSDP = "v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 8\r\na=sendonly\r\na=rtcp-mux\r\na=ice-ufrag:test\r\na=ice-pwd:synthetic\r\na=fingerprint:sha-256 00\r\na=rtpmap:8 PCMA/8000\r\n"

type talkFixtureLink struct {
	done    chan struct{}
	stopped chan struct{}
	once    sync.Once
}

func (l *talkFixtureLink) Done() <-chan struct{} { return l.done }
func (l *talkFixtureLink) Stop(context.Context) error {
	l.once.Do(func() { close(l.stopped) })
	return nil
}

type talkFixtureBackend struct {
	cs.TalkBackend
	opened chan *talkFixtureLink
}

func (b *talkFixtureBackend) OpenTalk(_ context.Context, _ netip.Addr, _ []byte, _ string) (cs.TalkMedia, string, error) {
	l := &talkFixtureLink{done: make(chan struct{}), stopped: make(chan struct{})}
	b.opened <- l
	return l, "fixture answer", nil
}

func TestTalkLeaseOwnershipAndTransportLoss(t *testing.T) {
	service, backend, epoch, owner, viewer := talkFixture(t)
	req := func(n int) api.StartTalkRequest {
		return api.StartTalkRequest{Mutation: api.Mutation{RuntimeEpoch: epoch, OperationKey: fmt.Sprintf("%032x", n)},
			Offer: api.SDPOffer{Type: "offer", SDP: talkSDP}}
	}
	if _, err := service.Start(viewer, "c260", req(1)); cs.DescribeError(err).Code != cs.CodeAccessDenied {
		t.Fatalf("view-only start: %v", err)
	}
	first, err := service.Start(owner, "c260", req(1))
	if err != nil {
		t.Fatal(err)
	}
	l := <-backend.opened
	replayed, err := service.Start(owner, "c260", req(1))
	if err != nil || replayed.ID != first.ID {
		t.Fatalf("start replay: %v", err)
	}
	if _, err = service.Start(owner, "c260", req(2)); cs.DescribeError(err).Code != cs.CodeCameraBusy {
		t.Fatalf("contended start: %v", err)
	}
	if err = service.Stop(viewer, "c260", first.ID); cs.DescribeError(err).Code != cs.CodeAccessDenied {
		t.Fatalf("cross-actor stop: %v", err)
	}
	renewal, err := service.Renew(owner, "c260", first.ID)
	if err != nil || renewal.ExpiresAt.Before(first.ExpiresAt) || renewal.ExpiresAt.After(first.HardExpiresAt) {
		t.Fatalf("renewal: %v", err)
	}
	close(l.done)
	select {
	case <-l.stopped:
	case <-time.After(time.Second):
		t.Fatal("transport loss did not stop the worker")
	}
	if err = service.Stop(owner, "c260", first.ID); err != nil {
		t.Fatal(err)
	}
	second, err := service.Start(owner, "c260", req(2))
	if err != nil {
		t.Fatal(err)
	}
	secondLink := <-backend.opened
	if err = service.Stop(owner, "c260", first.ID); err != nil {
		t.Fatal(err)
	}
	select {
	case <-secondLink.stopped:
		t.Fatal("old release stopped its replacement")
	default:
	}
	if err = service.Stop(owner, "c260", second.ID); err != nil {
		t.Fatal(err)
	}
	select {
	case <-secondLink.stopped:
	default:
		t.Fatal("stop returned before worker drain")
	}
}

func TestTalkOfferRejectsOtherDirectionsAndMedia(t *testing.T) {
	if !cs.TalkAudioSDP(talkSDP, "sendonly") {
		t.Fatal("valid talk offer rejected")
	}
	for _, invalid := range []string{
		strings.ReplaceAll(talkSDP, "sendonly", "sendrecv"),
		strings.ReplaceAll(talkSDP, "SAVPF 8", "SAVPF 8 111"),
		talkSDP + "m=video 0 UDP/TLS/RTP/SAVPF 96\r\n",
		talkSDP + "a=recvonly\r\n",
		strings.ReplaceAll(talkSDP, "PCMA/8000", "PCMU/8000"),
		strings.ReplaceAll(talkSDP, "a=rtcp-mux\r\n", ""),
	} {
		if cs.TalkAudioSDP(invalid, "sendonly") {
			t.Fatal("unsafe talk offer accepted")
		}
	}
}

func talkFixture(t *testing.T) (*TalkService, *talkFixtureBackend, string, context.Context, context.Context) {
	t.Helper()
	const epoch = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	const key = config.ControlDeviceKey("physical")
	cfg := config.TapoSpeaker{CameraID: "c260", StreamID: "default", PhysicalID: "physical", Address: "192.168.55.10",
		Identity: strings.Repeat("a", 64), OwnerPassword: "env://T07_TEST_OWNER_SECRET", Talk: []string{"owner"}}
	t.Setenv("T07_TEST_OWNER_SECRET", "synthetic")
	camera := &CameraService{activeWork: map[*deviceWork]bool{}, privacyBlocked: map[config.ControlDeviceKey]bool{}, privacyChanging: map[config.ControlDeviceKey]bool{}}
	state := &catalogSnapshot{
		cameras: map[cs.CameraID]config.CatalogCamera{"c260": {
			Camera: cs.Camera{ID: "c260", PhysicalID: "physical"}, Playback: config.PlaybackEndpoint{Host: cfg.Address},
			Sources:      map[cs.StreamID]cs.SourceKey{"default": "test-source"},
			ManagedOwner: "owner", Privacy: config.PrivacyOff,
		}},
		deviceKeys: map[cs.CameraID]config.ControlDeviceKey{"c260": key},
		managers:   map[string]bool{"owner": true},
		access: map[string]map[scope]rights{
			"owner": {{"c260", "default"}: {view: true}}, "viewer": {{"c260", "default"}: {view: true}},
		},
		revision: api.CatalogRevision{RuntimeEpoch: epoch, Generation: 1},
	}
	camera.catalogState.Store(state)
	backend := &talkFixtureBackend{opened: make(chan *talkFixtureLink, 4)}
	resolver := NewManagedSecrets(environment.New(environment.Config{}))
	t.Cleanup(resolver.Close)
	service, err := NewTalkService(camera, backend, resolver, []SpeakerBinding{{Config: cfg, Check: func(context.Context) error { return nil }}})
	if err != nil {
		t.Fatal(err)
	}
	runtime, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	parent, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if err = service.Open(runtime, filepath.Join(parent, "speaker"), "talk-test"); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), time.Second)
		defer cancel()
		if err := service.Close(ctx); err != nil {
			t.Error(err)
		}
	})
	service.enabled["c260"] = service.stamp(state, service.bindings["c260"])
	return service, backend, epoch, WithPrincipal(runtime, "owner"), WithPrincipal(runtime, "viewer")
}

func TestTalkExpiryAndPrivacyFence(t *testing.T) {
	service, backend, epoch, owner, _ := talkFixture(t)
	req := api.StartTalkRequest{Mutation: api.Mutation{RuntimeEpoch: epoch, OperationKey: strings.Repeat("b", 32)}, Offer: api.SDPOffer{Type: "offer", SDP: talkSDP}}
	first, err := service.Start(owner, "c260", req)
	if err != nil {
		t.Fatal(err)
	}
	media := <-backend.opened
	service.viewer.mu.Lock()
	current := service.sessions[first.ID]
	current.lease = time.Now().Add(-time.Second)
	current.changed <- struct{}{}
	service.viewer.mu.Unlock()
	select {
	case <-media.stopped:
	case <-time.After(time.Second):
		t.Fatal("expired talk did not drain")
	}
	if err = service.Stop(owner, "c260", first.ID); err != nil {
		t.Fatal(err)
	}
	req.OperationKey = strings.Repeat("c", 32)
	second, err := service.Start(owner, "c260", req)
	if err != nil {
		t.Fatal(err)
	}
	media = <-backend.opened
	_, workers, err := service.viewer.fenceDevicePrivacy(owner, "c260")
	if err != nil || len(workers) != 1 {
		t.Fatalf("privacy did not fence the speaker: %v", err)
	}
	select {
	case <-media.stopped:
	case <-time.After(time.Second):
		t.Fatal("privacy did not stop the worker")
	}
	if _, err = service.Renew(owner, "c260", second.ID); cs.DescribeError(err).Code != cs.CodeAccessDenied {
		t.Fatalf("privacy allowed renewal: %v", err)
	}
}

func TestTalkDisableDrainsAndRejectsStaleRevision(t *testing.T) {
	service, backend, epoch, owner, _ := talkFixture(t)
	settings, err := service.Settings(owner, "c260")
	if err != nil || !settings.Enabled {
		t.Fatalf("initial settings: %v", err)
	}
	request := api.StartTalkRequest{Mutation: api.Mutation{RuntimeEpoch: epoch, OperationKey: strings.Repeat("d", 32)},
		Offer: api.SDPOffer{Type: "offer", SDP: talkSDP}}
	if _, err = service.Start(owner, "c260", request); err != nil {
		t.Fatal(err)
	}
	link := <-backend.opened
	disabled, err := service.SaveSpeaker(owner, "c260", "", api.SpeakerDraftAction{}, settings.CatalogRevision, settings.Revision)
	if err != nil || disabled.Enabled || disabled.Revision <= settings.Revision {
		t.Fatalf("disable: %v", err)
	}
	select {
	case <-link.stopped:
	default:
		t.Fatal("disable returned before the speaker worker stopped")
	}
	if _, err = service.SaveSpeaker(owner, "c260", "", api.SpeakerDraftAction{}, settings.CatalogRevision, settings.Revision); api.ManagementPublicError(err).Error.Code != string(api.CodeCatalogConflict) {
		t.Fatalf("stale disable: %v", err)
	}
	request.OperationKey = strings.Repeat("e", 32)
	if _, err = service.Start(owner, "c260", request); cs.DescribeError(err).Code != cs.CodeAccessDenied {
		t.Fatalf("disabled speaker accepted talk: %v", err)
	}
}

func TestTalkReplacementDrainsOnlyAfterCurrentProof(t *testing.T) {
	service, backend, epoch, owner, viewer := talkFixture(t)
	settings, err := service.Settings(owner, "c260")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = service.Settings(viewer, "c260"); cs.DescribeError(err).Code != cs.CodeAccessDenied {
		t.Fatalf("view-only speaker settings: %v", err)
	}
	draft, err := service.CreateDraft(owner, "c260", settings.CatalogRevision)
	if err != nil {
		t.Fatal(err)
	}
	// Model the durable save after the speaker test has succeeded and drained.
	service.viewer.mu.Lock()
	proof := service.drafts[draft.ID]
	proof.public.Checked, proof.public.Tested = true, true
	proof.public.Revision++
	current := proof.public.Revision
	service.viewer.mu.Unlock()

	request := api.StartTalkRequest{Mutation: api.Mutation{RuntimeEpoch: epoch, OperationKey: strings.Repeat("f", 32)},
		Offer: api.SDPOffer{Type: "offer", SDP: talkSDP}}
	first, err := service.Start(owner, "c260", request)
	if err != nil {
		t.Fatal(err)
	}
	link := <-backend.opened
	if _, err = service.SaveSpeaker(owner, "c260", draft.ID, api.SpeakerDraftAction{
		ExpectedRevision: draft.Revision, Confirmed: true,
	}, api.CatalogRevision{}, 0); cs.DescribeError(err).Code != cs.CodeConflict {
		t.Fatalf("stale replacement: %v", err)
	}
	if _, err = service.Renew(owner, "c260", first.ID); err != nil {
		t.Fatalf("stale replacement disrupted existing talk: %v", err)
	}
	replaced, err := service.SaveSpeaker(owner, "c260", draft.ID, api.SpeakerDraftAction{
		ExpectedRevision: current, Confirmed: true,
	}, api.CatalogRevision{}, 0)
	if err != nil || !replaced.Enabled || replaced.Revision <= settings.Revision {
		t.Fatalf("replacement was not saved: %v", err)
	}
	select {
	case <-link.stopped:
	default:
		t.Fatal("replacement returned before the active speaker worker stopped")
	}
}
