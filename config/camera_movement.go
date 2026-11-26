package config

import (
	"net/netip"
	"slices"

	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
	"github.com/goliatone/go-cam-stream/pkg/camstream/strategies/rtsp"
	secrets "github.com/goliatone/go-secrets"
)

const MovementONVIF = "onvif"

// CameraMovement opts a camera and specific viewers into motor control.
// The address must match the private address in the active camera catalog.
type CameraMovement struct {
	CameraID  cs.CameraID `koanf:"camera_id"`
	Driver    string      `koanf:"driver"`
	Address   string      `koanf:"address"`
	Port      uint16      `koanf:"port"`
	Operators []string    `koanf:"operators"`
	InvertPan bool        `koanf:"invert_pan"`
}

// MovementConnection is the adapter's independently typed input. The endpoint
// is pinned by the host before an adapter receives it.
type MovementConnection struct {
	Endpoint    netip.AddrPort    `json:"-"`
	UsernameRef secrets.Reference `json:"-"`
	PasswordRef secrets.Reference `json:"-"`
}

func (MovementConnection) String() string   { return "[movement connection]" }
func (MovementConnection) GoString() string { return "[movement connection]" }

type MovementBinding struct {
	Driver     string             `json:"-"`
	Connection MovementConnection `json:"-"`
	InvertPan  bool               `json:"-"`
	Device     MovementDevice     `json:"-"`
	Revision   string             `json:"-"`
}

func legacyMovement(entry CameraMovement, playback cs.CameraConfig) (*MovementBinding, ActionGrants) {
	if entry.Driver == "" {
		return nil, nil
	}
	cfg, ok := playback.(rtsp.Config)
	addr, addrErr := netip.ParseAddr(entry.Address)
	host, hostErr := netip.ParseAddr(cfg.Host)
	if !ok || addrErr != nil || hostErr != nil || host.Unmap() != addr.Unmap() ||
		cfg.UsernameRef.URI() == "" || cfg.PasswordRef.URI() == "" {
		return nil, nil
	}
	return &MovementBinding{
		Driver: entry.Driver,
		Connection: MovementConnection{
			Endpoint: netip.AddrPortFrom(addr.Unmap(), entry.Port), UsernameRef: cfg.UsernameRef, PasswordRef: cfg.PasswordRef,
		},
		InvertPan: entry.InvertPan,
	}, ActionGrants{ActionMove: slices.Clone(entry.Operators)}
}

func validateCameraMovement(entries []CameraMovement) error {
	seen := make(map[cs.CameraID]bool, len(entries))
	for _, entry := range entries {
		addr, err := netip.ParseAddr(entry.Address)
		if err != nil || !addr.IsPrivate() || addr.Zone() != "" || entry.Port == 0 ||
			entry.Driver != MovementONVIF || !ValidID(string(entry.CameraID)) || seen[entry.CameraID] ||
			len(entry.Operators) == 0 {
			return invalid()
		}
		seen[entry.CameraID] = true
		for _, login := range entry.Operators {
			if !ValidLogin(login) {
				return invalid()
			}
		}
	}
	return nil
}

// MovementDevice is private evidence from an authenticated read-only check.
type MovementDevice struct {
	Identity ControlDeviceKey
	Firmware string
	Target   string // opaque adapter-specific control profile
}

// Accepts checks admission evidence. Older persisted bindings identify the
// device and firmware without a profile fingerprint.
func (expected MovementDevice) Accepts(actual MovementDevice) bool {
	return expected.Identity == "" || (expected.Identity == actual.Identity &&
		expected.Firmware == actual.Firmware && (expected.Target == "" || expected.Target == actual.Target))
}

func (expected MovementDevice) SameTarget(actual MovementDevice) bool {
	return expected.Identity != "" && expected.Identity == actual.Identity &&
		expected.Target != "" && expected.Target == actual.Target
}
