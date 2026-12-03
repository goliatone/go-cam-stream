package onvif

import (
	"context"
	"math"
	"strings"
	"time"

	"github.com/goliatone/go-cam-stream/config"
	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
)

// Only firmware with independently verified preset writes and Stop qualifies.
func (i deviceInformation) supportsPresets() bool {
	return strings.EqualFold(i.Manufacturer, "tp-link") && i.Model == "Tapo C260" && i.HardwareId == "1.0" &&
		i.FirmwareVersion == "1.2.3 Build 260805 Rel.20715n"
}

type panTilt struct {
	X *float64 `xml:"x,attr"`
	Y *float64 `xml:"y,attr"`
}

func (p panTilt) position() (config.PresetPosition, bool) {
	if p.X == nil || p.Y == nil {
		return config.PresetPosition{}, false
	}
	position := config.PresetPosition{Pan: *p.X, Tilt: *p.Y}
	return position, position.Valid()
}

func (e endpoint) listPresets(ctx context.Context, target movementTarget) ([]config.DevicePreset, error) {
	var response struct {
		Presets []struct {
			Token string  `xml:"token,attr"`
			Name  string  `xml:"Name"`
			Pose  panTilt `xml:"PTZPosition>PanTilt"`
		} `xml:"Preset"`
	}
	if err := e.call(ctx, target.ptz, ptzNS, "GetPresets", tokenXML("ProfileToken", target.profile), &response); err != nil {
		return nil, err
	}
	presets := make([]config.DevicePreset, 0, len(response.Presets))
	tokens := map[string]bool{}
	for _, row := range response.Presets {
		position, valid := row.Pose.position()
		if !valid || row.Token == "" || len(row.Token) > 128 || len(row.Name) > 256 || tokens[row.Token] {
			return nil, cs.NewError(cs.CodeSourceUnavailable, nil)
		}
		tokens[row.Token] = true
		presets = append(presets, config.DevicePreset{Token: row.Token, Name: row.Name, Position: position})
	}
	if len(presets) > presetCapacity {
		return nil, cs.NewError(cs.CodeSourceUnavailable, nil)
	}
	return presets, nil
}

const presetCapacity = 8 // the qualified C260 reports eight slots shared by its profiles

func (c *Client) openPresets(ctx context.Context, binding config.MovementBinding) (endpoint, movementTarget, func(), error) {
	conn, closeConn, err := c.connect(ctx, binding.Connection)
	if err != nil {
		return endpoint{}, movementTarget{}, nil, err
	}
	target, err := conn.movementTarget(ctx)
	if err == nil && !binding.Device.Accepts(target.device) {
		err = cs.NewError(cs.CodeConflict, nil)
	}
	if err == nil && !target.info.supportsPresets() {
		err = cs.NewError(cs.CodeUnsupported, nil)
	}
	if err != nil {
		closeConn()
		return endpoint{}, target, nil, err
	}
	return conn, target, closeConn, nil
}

func (c *Client) ListPresets(ctx context.Context, binding config.MovementBinding) (config.PresetInventory, error) {
	conn, target, closeConn, err := c.openPresets(ctx, binding)
	if err != nil {
		return config.PresetInventory{Device: target.device}, err
	}
	defer closeConn()
	presets, err := conn.listPresets(ctx, target)
	return config.PresetInventory{Device: target.device, Capacity: presetCapacity, Presets: presets}, err
}

// CreatePreset never supplies a token. ONVIF interprets a supplied token as
// permission to overwrite a previously stored preset.
func (c *Client) CreatePreset(ctx context.Context, binding config.MovementBinding, marker string) (string, error) {
	conn, target, closeConn, err := c.openPresets(ctx, binding)
	if err != nil {
		return "", err
	}
	defer closeConn()
	var reply struct{ PresetToken string }
	err = conn.call(ctx, target.ptz, ptzNS, "SetPreset",
		tokenXML("ProfileToken", target.profile)+tokenXML("PresetName", marker), &reply)
	return reply.PresetToken, err
}

func (e endpoint) requirePreset(ctx context.Context, target movementTarget, expected config.DevicePreset) error {
	presets, err := e.listPresets(ctx, target)
	if err != nil {
		return err
	}
	for _, preset := range presets {
		if preset == expected {
			return nil
		}
	}
	return cs.NewError(cs.CodeConflict, nil)
}

func (c *Client) RemovePreset(ctx context.Context, binding config.MovementBinding, preset config.DevicePreset) error {
	conn, target, closeConn, err := c.openPresets(ctx, binding)
	if err != nil {
		return err
	}
	defer closeConn()
	if err = conn.requirePreset(ctx, target, preset); err != nil {
		return err
	}
	return conn.call(ctx, target.ptz, ptzNS, "RemovePreset",
		tokenXML("ProfileToken", target.profile)+tokenXML("PresetToken", preset.Token), nil)
}

func (c *Client) RecallPreset(ctx context.Context, binding config.MovementBinding, preset config.DevicePreset) (config.MovementDevice, error) {
	conn, target, closeConn, err := c.openPresets(ctx, binding)
	if err != nil {
		return target.device, err
	}
	defer closeConn()
	if err = conn.requirePreset(ctx, target, preset); err != nil {
		return target.device, err
	}
	if err = ctx.Err(); err != nil {
		return target.device, err
	}
	err = conn.call(ctx, target.ptz, ptzNS, "GotoPreset",
		tokenXML("ProfileToken", target.profile)+tokenXML("PresetToken", preset.Token), nil)
	if err == nil {
		err = conn.awaitPreset(ctx, target, preset.Position)
	}
	if stopErr := conn.stopPreset(ctx, target); stopErr != nil {
		return target.device, stopErr
	}
	return target.device, err
}

func (e endpoint) awaitPreset(ctx context.Context, target movementTarget, want config.PresetPosition) error {
	ctx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	tick := time.NewTicker(150 * time.Millisecond)
	defer tick.Stop()
	matches := 0
	for {
		select {
		case <-ctx.Done():
			return cs.NewError(cs.CodeSourceUnavailable, nil)
		case <-tick.C:
			var response struct {
				Position panTilt `xml:"PTZStatus>Position>PanTilt"`
			}
			if err := e.call(ctx, target.ptz, ptzNS, "GetStatus", tokenXML("ProfileToken", target.profile), &response); err != nil {
				return err
			}
			got, valid := response.Position.position()
			if valid && math.Abs(got.Pan-want.Pan) < 0.005 && math.Abs(got.Tilt-want.Tilt) < 0.005 {
				matches++
				if matches == 2 {
					return nil
				}
			} else {
				matches = 0
			}
		}
	}
}

func (e endpoint) stopPreset(ctx context.Context, target movementTarget) error {
	cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), 2*time.Second)
	defer cancel()
	info, err := e.identify(cleanup)
	if err != nil || info.Identity != target.device.Identity || e.stop(cleanup, target) != nil {
		return cs.NewError(cs.CodeCleanupIncomplete, nil)
	}
	return nil
}
