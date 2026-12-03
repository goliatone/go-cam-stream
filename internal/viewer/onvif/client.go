// Package onvif implements short, authenticated ONVIF pan and tilt movements.
package onvif

import (
	"context"
	"net/http"
	"strings"
	"time"

	"github.com/goliatone/go-cam-stream/config"
	"github.com/goliatone/go-cam-stream/data/api"
	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
	secrets "github.com/goliatone/go-secrets"
)

const devicePath = "/onvif/device_service"

type Resolver interface {
	Resolve(context.Context, secrets.Reference) (*secrets.Value, error)
}

type Client struct {
	resolver Resolver
	http     *http.Client
}

func New(resolver Resolver) *Client {
	return &Client{resolver: resolver, http: &http.Client{
		Transport: &http.Transport{DisableKeepAlives: true},
		Timeout:   2 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}}
}

func (c *Client) Supports(connection config.MovementConnection) bool {
	addr := connection.Endpoint.Addr()
	return c.resolver != nil && addr.IsPrivate() && addr.Zone() == "" && connection.Endpoint.Port() != 0 &&
		connection.UsernameRef.URI() != "" && connection.PasswordRef.URI() != ""
}

func (c *Client) Nudge(ctx context.Context, connection config.MovementConnection, direction api.MoveDirection) error {
	_, err := c.NudgeVerified(ctx, connection, direction, config.MovementDevice{})
	return err
}

// NudgeVerified binds verification, movement and cleanup to one discovered PTZ
// target. The returned evidence identifies the target if Stop is uncertain.
func (c *Client) NudgeVerified(ctx context.Context, connection config.MovementConnection, direction api.MoveDirection, expected config.MovementDevice) (config.MovementDevice, error) {
	if !c.Supports(connection) || !direction.Valid() {
		return config.MovementDevice{}, cs.NewError(cs.CodeInvalidArgument, nil)
	}
	conn, cleanup, err := c.connect(ctx, connection)
	if err != nil {
		return config.MovementDevice{}, err
	}
	defer cleanup()
	target, err := conn.movementTarget(ctx)
	if err != nil {
		return config.MovementDevice{}, err
	}
	if !expected.Accepts(target.device) {
		return target.device, cs.NewError(cs.CodeConflict, nil)
	}
	if err := ctx.Err(); err != nil {
		return config.MovementDevice{}, err
	}

	moveErr := conn.call(ctx, target.ptz, ptzNS, "RelativeMove", tokenXML("ProfileToken", target.profile)+translation(direction), nil)
	if moveErr == nil {
		// The C260 completes a small step within this window. Send Stop even
		// when the browser disconnects or a submitted move has an uncertain reply.
		timer := time.NewTimer(400 * time.Millisecond)
		select {
		case <-timer.C:
		case <-ctx.Done():
			moveErr = ctx.Err()
		}
		timer.Stop()
	}
	stopCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 2*time.Second)
	defer cancel()
	device, err := conn.identify(stopCtx)
	if err != nil || device.Identity != target.device.Identity {
		return target.device, cs.NewError(cs.CodeCleanupIncomplete, nil)
	}
	if err := conn.stop(stopCtx, target); err != nil {
		return target.device, cs.NewError(cs.CodeCleanupIncomplete, nil)
	}
	return target.device, moveErr
}

// VerifyMovement reads the movement profile and stable identity without moving.
func (c *Client) VerifyMovement(ctx context.Context, connection config.MovementConnection) (config.MovementDevice, error) {
	conn, cleanup, err := c.connect(ctx, connection)
	if err != nil {
		return config.MovementDevice{}, err
	}
	defer cleanup()
	target, err := conn.movementTarget(ctx)
	return target.device, err
}

type movementTarget struct {
	ptz, profile string
	device       config.MovementDevice
	info         deviceInformation
}

func (conn endpoint) movementTarget(ctx context.Context) (movementTarget, error) {
	ptz, profile, err := conn.movementProfile(ctx)
	if err != nil {
		return movementTarget{}, err
	}
	info, err := conn.deviceInfo(ctx)
	if err != nil {
		return movementTarget{}, err
	}
	device := info.movementDevice()
	device.Target = string(config.VerifiedControlKey("onvif-target\x00" + ptz + "\x00" + profile))
	return movementTarget{ptz: ptz, profile: profile, device: device, info: info}, nil
}

type deviceInformation struct {
	Manufacturer    string
	Model           string
	HardwareId      string
	SerialNumber    string
	FirmwareVersion string
}

func (conn endpoint) deviceInfo(ctx context.Context) (deviceInformation, error) {
	var info deviceInformation
	if err := conn.call(ctx, devicePath, deviceNS, "GetDeviceInformation", "", &info); err != nil {
		return deviceInformation{}, err
	}
	if strings.TrimSpace(info.SerialNumber) == "" {
		return deviceInformation{}, cs.NewError(cs.CodeUnsupported, nil)
	}
	return info, nil
}

func (info deviceInformation) movementDevice() config.MovementDevice {
	return config.MovementDevice{
		Identity: config.VerifiedControlKey(strings.Join([]string{"onvif", info.Manufacturer, info.Model, info.SerialNumber}, "\x00")),
		Firmware: info.FirmwareVersion,
	}
}

func (conn endpoint) identify(ctx context.Context) (config.MovementDevice, error) {
	info, err := conn.deviceInfo(ctx)
	if err != nil {
		return config.MovementDevice{}, err
	}
	return info.movementDevice(), nil
}

// StopMovement allows an authorized check to recover a previously uncertain Stop.
func (c *Client) StopMovement(ctx context.Context, connection config.MovementConnection, expected config.MovementDevice) error {
	conn, cleanup, err := c.connect(ctx, connection)
	if err != nil {
		return err
	}
	defer cleanup()
	target, err := conn.movementTarget(ctx)
	if err != nil {
		return err
	}
	if !expected.SameTarget(target.device) {
		return cs.NewError(cs.CodeConflict, nil)
	}
	return conn.stop(ctx, target)
}

func (conn endpoint) stop(ctx context.Context, target movementTarget) error {
	return conn.call(ctx, target.ptz, ptzNS, "Stop", tokenXML("ProfileToken", target.profile)+"<n:PanTilt>true</n:PanTilt><n:Zoom>false</n:Zoom>", nil)
}

func (c *Client) connect(ctx context.Context, connection config.MovementConnection) (endpoint, func(), error) {
	if !c.Supports(connection) {
		return endpoint{}, nil, cs.NewError(cs.CodeInvalidArgument, nil)
	}
	username, err := c.resolve(ctx, connection.UsernameRef)
	if err != nil {
		return endpoint{}, nil, err
	}
	password, err := c.resolve(ctx, connection.PasswordRef)
	if err != nil {
		username.Destroy()
		return endpoint{}, nil, err
	}
	return endpoint{c.http, connection.Endpoint, username.Bytes(), password.Bytes()}, func() {
		username.Destroy()
		password.Destroy()
	}, nil
}

func (conn endpoint) movementProfile(ctx context.Context) (string, string, error) {
	var caps struct {
		Media string `xml:"Capabilities>Media>XAddr"`
		PTZ   string `xml:"Capabilities>PTZ>XAddr"`
	}
	if err := conn.call(ctx, devicePath, deviceNS, "GetCapabilities", "<n:Category>All</n:Category>", &caps); err != nil {
		return "", "", err
	}
	media, ptz := conn.path(caps.Media), conn.path(caps.PTZ)
	if media == "" || ptz == "" {
		return "", "", cs.NewError(cs.CodeUnsupported, nil)
	}
	profile, err := conn.relativeProfile(ctx, media, ptz)
	if err != nil {
		return "", "", err
	}
	return ptz, profile, nil
}

func (c *Client) resolve(ctx context.Context, ref secrets.Reference) (*secrets.Value, error) {
	value, err := c.resolver.Resolve(ctx, ref)
	if err != nil || value.Len() == 0 || value.Expired(time.Now()) || ctx.Err() != nil {
		value.Destroy()
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, cs.NewError(cs.CodeSourceUnavailable, nil)
	}
	return value, nil
}

type axisRange struct {
	Min float64
	Max float64
}

func (p endpoint) relativeProfile(ctx context.Context, mediaPath, ptzPath string) (string, error) {
	type configuration struct {
		Token string `xml:"token,attr"`
	}
	var reply struct {
		Items []struct {
			Token  string        `xml:"token,attr"`
			Config configuration `xml:"PTZConfiguration"`
		} `xml:"Profiles"`
	}
	if err := p.call(ctx, mediaPath, mediaNS, "GetProfiles", "", &reply); err != nil {
		return "", err
	}
	for _, profile := range reply.Items {
		if profile.Token == "" || profile.Config.Token == "" {
			continue
		}
		var options struct {
			Spaces []struct {
				X axisRange `xml:"XRange"`
				Y axisRange `xml:"YRange"`
			} `xml:"PTZConfigurationOptions>Spaces>RelativePanTiltTranslationSpace"`
		}
		if err := p.call(ctx, ptzPath, ptzNS, "GetConfigurationOptions", tokenXML("ConfigurationToken", profile.Config.Token), &options); err != nil {
			return "", err
		}
		for _, space := range options.Spaces {
			if space.X.Min <= -step && space.X.Max >= step && space.Y.Min <= -step && space.Y.Max >= step {
				return profile.Token, nil
			}
		}
	}
	return "", cs.NewError(cs.CodeUnsupported, nil)
}

const step = 0.035

func translation(direction api.MoveDirection) string {
	x, y := "0", "0"
	switch direction {
	case api.MoveLeft:
		x = "-0.035"
	case api.MoveRight:
		x = "0.035"
	case api.MoveUp:
		y = "0.035"
	case api.MoveDown:
		y = "-0.035"
	}
	return `<n:Translation><tt:PanTilt x="` + x + `" y="` + y + `"/></n:Translation>`
}

func tokenXML(tag, value string) string {
	var escaped strings.Builder
	escape(&escaped, value)
	return "<n:" + tag + ">" + escaped.String() + "</n:" + tag + ">"
}
