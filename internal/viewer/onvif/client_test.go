package onvif

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/netip"
	"slices"
	"strings"
	"testing"

	"github.com/goliatone/go-cam-stream/data/api"
	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
	"github.com/goliatone/go-cam-stream/pkg/camstream/strategies/rtsp"
	secrets "github.com/goliatone/go-secrets"
)

type resolverFunc func(context.Context, secrets.Reference) (*secrets.Value, error)

func (f resolverFunc) Resolve(ctx context.Context, ref secrets.Reference) (*secrets.Value, error) {
	return f(ctx, ref)
}

type onvifTransport func(*http.Request) (*http.Response, error)

func (f onvifTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestNudgeStopsAfterRequestCancellation(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	const address = "192.168.1.2:2020"
	username, _ := secrets.ParseReference("env://ONVIF_USERNAME")
	password, _ := secrets.ParseReference("env://ONVIF_PASSWORD")
	device := cs.Camera{Config: rtsp.Config{Host: "192.168.1.2", UsernameRef: username, PasswordRef: password}}
	client := New(resolverFunc(func(context.Context, secrets.Reference) (*secrets.Value, error) {
		return secrets.NewValue([]byte("test-value"), secrets.ValueOptions{})
	}))
	var calls []string
	client.http.Transport = onvifTransport(func(r *http.Request) (*http.Response, error) {
		if r.URL.Host != address {
			t.Fatal("ONVIF request left the pinned camera address")
		}
		raw, err := io.ReadAll(r.Body)
		if err != nil {
			t.Fatal(err)
		}
		action := r.Header.Get("Content-Type")
		op := strings.TrimSuffix(action[strings.LastIndex(action, "/")+1:], `"`)
		calls = append(calls, op)
		namespace, result := ptzNS, ""
		switch op {
		case "GetCapabilities":
			namespace = deviceNS
			result = "<Capabilities><Media><XAddr>http://" + address + "/media</XAddr></Media><PTZ><XAddr>http://" + address + "/ptz</XAddr></PTZ></Capabilities>"
		case "GetProfiles":
			namespace = mediaNS
			result = `<Profiles token="main"><PTZConfiguration token="one"/></Profiles>`
		case "GetConfigurationOptions":
			result = `<PTZConfigurationOptions><Spaces><RelativePanTiltTranslationSpace>
<XRange><Min>-1</Min><Max>1</Max></XRange><YRange><Min>-1</Min><Max>1</Max></YRange>
</RelativePanTiltTranslationSpace></Spaces></PTZConfigurationOptions>`
		case "RelativeMove":
			if !strings.Contains(string(raw), `<tt:PanTilt x="-0.035" y="0"/>`) {
				t.Fatal("movement was not the bounded left step")
			}
			cancel()
		case "Stop":
			if r.Context().Err() != nil || !strings.Contains(string(raw), `<n:ProfileToken>main</n:ProfileToken>`) {
				t.Fatal("Stop did not reach the selected profile after cancellation")
			}
		default:
			t.Fatal("unexpected ONVIF operation")
		}
		body := `<s:Envelope xmlns:s="` + soapNS + `"><s:Body><` + op + `Response xmlns="` + namespace + `">` +
			result + `</` + op + `Response></s:Body></s:Envelope>`
		return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(body))}, nil
	})
	err := client.Nudge(ctx, device, netip.MustParseAddrPort(address), api.MoveLeft)
	if !errors.Is(err, context.Canceled) || !slices.Equal(calls, []string{"GetCapabilities", "GetProfiles", "GetConfigurationOptions", "RelativeMove", "Stop"}) {
		t.Fatalf("unexpected movement result: %v, %v", err, calls)
	}
}
