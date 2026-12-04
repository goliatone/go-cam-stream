package config

import (
	"net/netip"
	"path/filepath"

	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
)

type Talkback struct {
	Python string        `koanf:"python"`
	Tapo   []TapoSpeaker `koanf:"tapo"`
}

// TapoSpeaker is an administrator-provisioned candidate. Settings verifies and
// enables it. The owner secret remains a service reference throughout.
type TapoSpeaker struct {
	CameraID      cs.CameraID         `koanf:"camera_id"`
	StreamID      cs.StreamID         `koanf:"stream_id"`
	PhysicalID    cs.PhysicalCameraID `koanf:"physical_id"`
	Address       string              `koanf:"address"`
	Identity      string              `koanf:"identity"`
	OwnerPassword string              `koanf:"owner_password_ref"`
	Talk          []string            `koanf:"talk"`
}

func (c Talkback) validate() error {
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
			cameras[item.CameraID] || devices[item.Identity] || len(item.Talk) == 0 {
			return invalid()
		}
		cameras[item.CameraID], devices[item.Identity] = true, true
		for _, login := range item.Talk {
			if !ValidLogin(login) {
				return invalid()
			}
		}
	}
	return nil
}
