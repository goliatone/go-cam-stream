package config

import (
	"net/netip"
	"path/filepath"

	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
)

// DevicePrivacy provisions identity-pinned local control. Credentials remain
// service references, separate from the camera account used for playback.
type DevicePrivacy struct {
	Python string        `koanf:"python"`
	Tapo   []TapoPrivacy `koanf:"tapo"`
}

type TapoPrivacy struct {
	CameraID      cs.CameraID         `koanf:"camera_id"`
	StreamID      cs.StreamID         `koanf:"stream_id"`
	PhysicalID    cs.PhysicalCameraID `koanf:"physical_id"`
	Address       string              `koanf:"address"`
	Identity      string              `koanf:"identity"`
	OwnerPassword string              `koanf:"owner_password_ref"`
}

func (c DevicePrivacy) validate() error {
	if len(c.Tapo) == 0 {
		return nil
	}
	if len(c.Tapo) > 128 || !filepath.IsAbs(c.Python) || filepath.Clean(c.Python) != c.Python {
		return invalid()
	}
	cameras, devices := map[cs.CameraID]bool{}, map[string]bool{}
	for _, item := range c.Tapo {
		addr, err := netip.ParseAddr(item.Address)
		_, secretErr := rtspReference(item.OwnerPassword)
		if err != nil || !addr.Is4() || !addr.IsPrivate() || addr.String() != item.Address ||
			!ValidID(string(item.CameraID)) || !ValidID(string(item.StreamID)) || !ValidID(string(item.PhysicalID)) ||
			!archiveIdentity.MatchString(item.Identity) || item.OwnerPassword == "" || secretErr != nil ||
			cameras[item.CameraID] || devices[item.Identity] {
			return invalid()
		}
		cameras[item.CameraID], devices[item.Identity] = true, true
	}
	return nil
}
