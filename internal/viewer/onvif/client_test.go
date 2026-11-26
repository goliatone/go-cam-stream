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

	"github.com/goliatone/go-cam-stream/config"
	"github.com/goliatone/go-cam-stream/data/api"
	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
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
	device := config.MovementConnection{Endpoint: netip.MustParseAddrPort(address), UsernameRef: username, PasswordRef: password}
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
		case "GetDeviceInformation":
			namespace = deviceNS
			result = "<Manufacturer>Fixture</Manufacturer><Model>PTZ</Model><FirmwareVersion>1.2</FirmwareVersion><SerialNumber>device-17</SerialNumber>"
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
	verified, err := client.VerifyMovement(ctx, device)
	if err != nil || verified.Identity == "" || verified.Firmware != "1.2" || verified.Target == "" ||
		!slices.Equal(calls, []string{"GetCapabilities", "GetProfiles", "GetConfigurationOptions", "GetDeviceInformation"}) {
		t.Fatalf("read-only device verification: %+v, %v, %v", verified, err, calls)
	}
	calls = nil
	wrongTarget := verified
	wrongTarget.Target = "different-profile"
	err = client.StopMovement(ctx, device, wrongTarget)
	if cs.DescribeError(err).Code != cs.CodeConflict || slices.Contains(calls, "Stop") {
		t.Fatalf("Stop used a mismatched target: %v %v", err, calls)
	}
	calls = nil
	actual, err := client.NudgeVerified(ctx, device, api.MoveLeft, verified)
	if actual != verified || !errors.Is(err, context.Canceled) || !slices.Equal(calls, []string{"GetCapabilities", "GetProfiles", "GetConfigurationOptions", "GetDeviceInformation", "RelativeMove", "GetDeviceInformation", "Stop"}) {
		t.Fatalf("unexpected movement result: %v, %v", err, calls)
	}
}
