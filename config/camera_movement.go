package config

import (
	"net/netip"

	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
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
