package config

import (
	"crypto/sha256"
	"encoding/hex"
	"slices"

	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
	"github.com/goliatone/go-cam-stream/pkg/camstream/strategies/ec70"
	"github.com/goliatone/go-cam-stream/pkg/camstream/strategies/rtsp"
)

// PlaybackEndpoint is a credential-free projection for private address checks.
// Host and Port are canonical in prepared catalog records.
type PlaybackEndpoint struct {
	Strategy cs.StrategyID
	Host     string
	Port     uint16
}

func (PlaybackEndpoint) String() string   { return "[playback endpoint]" }
func (PlaybackEndpoint) GoString() string { return "[playback endpoint]" }

func (c CatalogCamera) PlaybackAddress() PlaybackEndpoint {
	if c.Playback.Host != "" {
		return c.Playback
	}
	return ProjectPlayback(c.Camera.Config)
}

// ProjectPlayback projects the built-in normalized configs. Custom providers
// can serve startup playback without participating in managed address admission.
func ProjectPlayback(source cs.CameraConfig) PlaybackEndpoint {
	switch cfg := source.(type) {
	case rtsp.Config:
		return PlaybackEndpoint{Strategy: rtsp.ID, Host: cfg.Host, Port: cfg.Port}
	case ec70.Config:
		return PlaybackEndpoint{Strategy: ec70.ID, Host: cfg.Host, Port: cfg.Port}
	default:
		return PlaybackEndpoint{}
	}
}

type ControlDeviceKey string

// DeviceAssociation is private evidence from a verified adapter or an
// authorized operator. Identity is scoped to the adapter's identity namespace.
// A new association can only be written through the verified settings flow.
type DeviceAssociation struct {
	Key      ControlDeviceKey `json:"key"`
	Revision string           `json:"revision"`
	Identity string           `json:"identity,omitempty"`
	Distinct bool             `json:"distinct,omitempty"`
}

func (DeviceAssociation) String() string   { return "[device association]" }
func (DeviceAssociation) GoString() string { return "[device association]" }

func (a DeviceAssociation) Bound() bool {
	return a.Key != "" && a.Revision != ""
}

func (a DeviceAssociation) ControlKey(physical cs.PhysicalCameraID) ControlDeviceKey {
	if a.Bound() {
		return a.Key
	}
	return deviceKey("legacy", string(physical))
}

func VerifiedControlKey(identity string) ControlDeviceKey {
	return deviceKey("verified", identity)
}

func deviceKey(namespace, id string) ControlDeviceKey {
	digest := sha256.Sum256([]byte(namespace + "\x00" + id))
	return ControlDeviceKey(hex.EncodeToString(digest[:]))
}

type CameraAction string

const (
	ActionMove         CameraAction = "move"
	ActionTalk         CameraAction = "talk"
	ActionReadAlerts   CameraAction = "read_alerts"
	ActionCaptureClips CameraAction = "capture_clips"
	ActionReplayMedia  CameraAction = "replay_media"
)

// ActionGrants are scoped to the catalog camera even when its device is shared.
// The viewer must also check the corresponding view and settings policy.
type ActionGrants map[CameraAction][]string

func (g ActionGrants) Allows(action CameraAction, login string) bool {
	return slices.Contains(g[action], login)
}

func (g ActionGrants) Clone() ActionGrants {
	if g == nil {
		return nil
	}
	out := make(ActionGrants, len(g))
	for action, logins := range g {
		out[action] = slices.Clone(logins)
	}
	return out
}

// PrivacyPhase is the persisted last known state of a configured privacy binding.
type PrivacyPhase string

const (
	PrivacyPending PrivacyPhase = "pending"
	PrivacyOn      PrivacyPhase = "on"
	PrivacyUnknown PrivacyPhase = "unknown"
	PrivacyOff     PrivacyPhase = "off"
)

func (p PrivacyPhase) Valid() bool {
	return p == PrivacyPending || p == PrivacyOn || p == PrivacyUnknown || p == PrivacyOff
}
