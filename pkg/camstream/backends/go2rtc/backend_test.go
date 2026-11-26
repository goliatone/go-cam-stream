package go2rtc

import (
	"context"
	"encoding/json"
	"errors"
	"net/url"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/goliatone/go-cam-stream/pkg/camstream"
)

type testSource string

func (testSource) Kind() camstream.SourceKind { return "test/rtsp" }

type testEncoder struct{}

func (testEncoder) Kind() camstream.SourceKind { return "test/rtsp" }
func (testEncoder) Encode(ctx context.Context, s camstream.Source) (Input, error) {
	if err := ctx.Err(); err != nil {
		return Input{}, err
	}
	v, ok := s.(testSource)
	if !ok {
		return Input{}, errors.New("unexpected source type")
	}
	return Input{URL: string(v)}, nil
}
func testConfig(t *testing.T) Config {
	t.Helper()
	return Config{Executable: "/usr/local/bin/go2rtc", RuntimeDir: filepath.Join(t.TempDir(), "runtime"), PrivatePorts: PortRange{35000, 35099}, MediaPorts: PortRange{35100, 35115}, MediaAddress: "127.0.0.1", CandidateAddress: "127.0.0.1", VerifyBoundary: ContainerBoundary, StartupTimeout: 4 * time.Second, FailureTimeout: 2 * time.Second, CleanupTimeout: 2 * time.Second, TermGrace: 100 * time.Millisecond, PollInterval: 100 * time.Millisecond}
}
func testSpec(key, url string) camstream.StreamSpec {
	return camstream.StreamSpec{Key: camstream.SourceKey(key), PhysicalCameraID: camstream.PhysicalCameraID(key), Source: testSource(url), Capabilities: camstream.MediaCapabilities{Video: true, Audio: true}}
}
func requireCode(t *testing.T, err error, code camstream.ErrorCode) {
	t.Helper()
	if err == nil || camstream.DescribeError(err).Code != code {
		t.Fatalf("got %v, want %s", err, code)
	}
}
func TestConstructorDefinitionsAndNeutralContracts(t *testing.T) {
	cfg := testConfig(t)
	b, err := New(cfg, testEncoder{})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = os.Stat(cfg.RuntimeDir); !os.IsNotExist(err) {
		t.Fatal("constructor performed runtime I/O")
	}
	ctx := context.Background()
	spec := testSpec("one", "rtsp://example.test/stream")
	first, err := b.EnsureStream(ctx, spec)
	if err != nil || first.Upstream != camstream.PresenceAbsent {
		t.Fatal(first, err)
	}
	_, err = b.EnsureStream(ctx, spec)
	if err != nil {
		t.Fatal(err)
	}
	spec.Source = testSource("rtsp://different.test/stream")
	_, err = b.EnsureStream(ctx, spec)
	requireCode(t, err, camstream.CodeConflict)
	_, err = b.CreateSession(ctx, camstream.SessionSpec{ID: "not-started", SourceKey: "one", Offer: camstream.Offer{SDP: "v=0\r\n"}})
	requireCode(t, err, camstream.CodeInvalidArgument)
	canceled, cancel := context.WithCancel(ctx)
	cancel()
	_, err = b.EnsureStream(canceled, spec)
	if !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	if err = b.RemoveStream(ctx, "one"); err != nil {
		t.Fatal(err)
	}
	_, err = b.StreamStatus(ctx, "one")
	requireCode(t, err, camstream.CodeNotFound)
	_, err = New(cfg, testEncoder{}, testEncoder{})
	requireCode(t, err, camstream.CodeInvalidArgument)
	cfg.VerifyBoundary = nil
	_, err = New(cfg, testEncoder{})
	requireCode(t, err, camstream.CodeInvalidArgument)
}

func TestPinnedArtifactMatchesDeploymentMetadata(t *testing.T) {
	body, err := os.ReadFile("../../../../data/runtime/go2rtc.lock.json")
	if err != nil {
		t.Fatal(err)
	}
	var pin struct {
		Version   string `json:"version"`
		Artifacts map[string]struct {
			SHA256 string `json:"sha256"`
		} `json:"artifacts"`
	}
	if err = json.Unmarshal(body, &pin); err != nil {
		t.Fatal(err)
	}
	if pin.Version != Version || pin.Artifacts["linux/arm64"].SHA256 != LinuxARM64SHA256 {
		t.Fatal("runtime pin drift")
	}
}

func TestMediaWorkerKeepsAddressSelectedAtAllocation(t *testing.T) {
	cfg := testConfig(t)
	current := "192.168.1.20"
	lookups := 0
	cfg.ResolveMediaAddress = func() string {
		lookups++
		return current
	}
	b, err := New(cfg, testEncoder{})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := b.allocate(true); err != nil || lookups != 0 {
		t.Fatalf("ingest allocation did %d lookups, error: %v", lookups, err)
	}
	first, err := b.allocate(false)
	if err != nil {
		t.Fatal(err)
	}
	current = "172.20.0.38"
	second, err := b.allocate(false)
	if err != nil {
		t.Fatal(err)
	}
	current = "0.0.0.0"
	_, err = b.allocate(false)
	requireCode(t, err, camstream.CodeInvalidArgument)
	for _, tc := range []struct {
		worker *worker
		want   string
	}{
		{first, "192.168.1.20"},
		{second, "172.20.0.38"},
	} {
		body, err := b.workerConfig(tc.worker, Input{URL: "rtsp://127.0.0.1:8554/cam"})
		if err != nil {
			t.Fatal(err)
		}
		var config struct {
			WebRTC struct {
				Listen     string
				Candidates []string
				Filters    struct{ IPs []string }
			}
		}
		if err := json.Unmarshal(body, &config); err != nil {
			t.Fatal(err)
		}
		endpoint := address(tc.want, tc.worker.media)
		webrtc := config.WebRTC
		if tc.worker.mediaAddress != tc.want || webrtc.Listen != endpoint || len(webrtc.Candidates) != 1 || webrtc.Candidates[0] != endpoint || len(webrtc.Filters.IPs) != 1 || webrtc.Filters.IPs[0] != tc.want {
			t.Fatalf("want address %s in the media worker, got %+v", endpoint, webrtc)
		}
	}
	if lookups != 3 {
		t.Fatalf("did %d lookups, want one per attempted media allocation", lookups)
	}
}

func TestClassifyIngestFailure(t *testing.T) {
	const endpoint = "192.168.1.201:554"
	const current = `{"level":"error","time":20,"message":"[rtsp]","stream":"stream","error":`
	type testCase struct {
		name string
		line string
		want camstream.ErrorCode
	}
	rtspCases := []testCase{
		{"host route", current + `"streams: dial tcp ` + endpoint + `: connect: no route to host"}`, camstream.CodeCameraUnreachable},
		{"connection refused", current + `"streams: dial tcp ` + endpoint + `: connect: connection refused"}`, camstream.CodeCameraUnreachable},
		{"wrong password", current + `"streams: wrong user/pass"}`, camstream.CodeAuthenticationFailed},
		{"missing password", current + `"streams: user/pass not provided"}`, camstream.CodeAuthenticationFailed},
		{"different endpoint", current + `"streams: dial tcp 192.168.1.10:554: connect: no route to host"}`, camstream.CodeSourceUnavailable},
		{"unknown error", current + `"streams: bad SDP from rtsp://private:secret@host/track"}`, camstream.CodeSourceUnavailable},
		{"wrong logger", `{"level":"error","time":20,"message":"[api]","stream":"stream","error":"streams: wrong user/pass"}`, camstream.CodeSourceUnavailable},
		{"stale error", `{"level":"error","time":5,"message":"[rtsp]","stream":"stream","error":"streams: wrong user/pass"}`, camstream.CodeSourceUnavailable},
	}
	const kasaHost = "192.0.2.5:19443"
	const kasaPath = "/https/stream/mixed"
	const request = current + `"streams: Get \"https://test%40example.test:***@`
	const tlsFailure = `\": remote error: tls: handshake failure"}`
	kasaCases := []testCase{
		{"TLS handshake", request + kasaHost + kasaPath + tlsFailure, camstream.CodeCameraTLSFailed},
		{"refused TCP", request + kasaHost + kasaPath + `\": dial tcp ` + kasaHost + `: connect: connection refused"}`, camstream.CodeCameraUnreachable},
		{"different endpoint", request + "192.0.2.6:19443" + kasaPath + tlsFailure, camstream.CodeSourceUnavailable},
		{"different path", request + kasaHost + "/other" + tlsFailure, camstream.CodeSourceUnavailable},
		{"unknown HTTP result", current + `"streams: EOF"}`, camstream.CodeSourceUnavailable},
	}
	for _, group := range []struct {
		endpoint url.URL
		cases    []testCase
	}{
		{url.URL{Scheme: "rtsp", Host: endpoint}, rtspCases},
		{url.URL{Scheme: "kasa", Host: kasaHost, Path: kasaPath}, kasaCases},
	} {
		for _, tc := range group.cases {
			t.Run(group.endpoint.Scheme+"/"+tc.name, func(t *testing.T) {
				if got := classifyIngestFailure([]byte("bad log line\n"+tc.line+"\n"), &group.endpoint, 10); got != tc.want {
					t.Fatalf("got %q, want %q", got, tc.want)
				}
			})
		}
	}
}
