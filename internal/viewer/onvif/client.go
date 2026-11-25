// Package onvif implements short, authenticated ONVIF pan and tilt movements.
package onvif

import (
	"context"
	"net/http"
	"net/netip"
	"strings"
	"time"

	"github.com/goliatone/go-cam-stream/data/api"
	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
	"github.com/goliatone/go-cam-stream/pkg/camstream/strategies/rtsp"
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

func (c *Client) Supports(camera cs.Camera, address netip.Addr) bool {
	cfg, ok := camera.Config.(rtsp.Config)
	host, err := netip.ParseAddr(cfg.Host)
	return c.resolver != nil && ok && err == nil && host.Unmap() == address &&
		cfg.UsernameRef.URI() != "" && cfg.PasswordRef.URI() != ""
}

func (c *Client) Nudge(ctx context.Context, camera cs.Camera, address netip.AddrPort, direction api.MoveDirection) error {
	if !c.Supports(camera, address.Addr()) || !address.Addr().IsPrivate() || !direction.Valid() {
		return cs.NewError(cs.CodeInvalidArgument, nil)
	}
	cfg := camera.Config.(rtsp.Config)
	username, err := c.resolve(ctx, cfg.UsernameRef)
	if err != nil {
		return err
	}
	defer username.Destroy()
	password, err := c.resolve(ctx, cfg.PasswordRef)
	if err != nil {
		return err
	}
	defer password.Destroy()
	conn := endpoint{c.http, address, username.Bytes(), password.Bytes()}

	var caps struct {
		Media string `xml:"Capabilities>Media>XAddr"`
		PTZ   string `xml:"Capabilities>PTZ>XAddr"`
	}
	if err := conn.call(ctx, devicePath, deviceNS, "GetCapabilities", "<n:Category>All</n:Category>", &caps); err != nil {
		return err
	}
	media, ptz := conn.path(caps.Media), conn.path(caps.PTZ)
	if media == "" || ptz == "" {
		return cs.NewError(cs.CodeUnsupported, nil)
	}
	profile, err := conn.relativeProfile(ctx, media, ptz)
	if err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}

	token := tokenXML("ProfileToken", profile)
	moveErr := conn.call(ctx, ptz, ptzNS, "RelativeMove", token+translation(direction), nil)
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
	if err := conn.call(stopCtx, ptz, ptzNS, "Stop", token+"<n:PanTilt>true</n:PanTilt><n:Zoom>false</n:Zoom>", nil); err != nil {
		return cs.NewError(cs.CodeCleanupIncomplete, nil)
	}
	return moveErr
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
