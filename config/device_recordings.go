package config

import (
	"net/netip"
	"path/filepath"
	"regexp"

	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
)

type DeviceRecordings struct {
	Python string                `koanf:"python"`
	FFmpeg string                `koanf:"ffmpeg"`
	Tapo   []TapoDeviceRecording `koanf:"tapo"`
}

type TapoDeviceRecording struct {
	CameraID      cs.CameraID         `koanf:"camera_id"`
	StreamID      cs.StreamID         `koanf:"stream_id"`
	PhysicalID    cs.PhysicalCameraID `koanf:"physical_id"`
	Address       string              `koanf:"address"`
	Identity      string              `koanf:"identity"`
	OwnerPassword string              `koanf:"owner_password_ref"`
	Replay        []string            `koanf:"replay"`
}

var archiveIdentity = regexp.MustCompile(`^[0-9a-f]{64}$`)

func (c DeviceRecordings) validate() error {
	if len(c.Tapo) == 0 {
		return nil
	}
	if !filepath.IsAbs(c.Python) || filepath.Clean(c.Python) != c.Python || !filepath.IsAbs(c.FFmpeg) || filepath.Clean(c.FFmpeg) != c.FFmpeg {
		return invalid()
	}
	seen := make(map[cs.CameraID]bool, len(c.Tapo))
	devices := make(map[string]bool, len(c.Tapo))
	for _, binding := range c.Tapo {
		address, err := netip.ParseAddr(binding.Address)
		_, secretErr := rtspReference(binding.OwnerPassword)
		if !ValidID(string(binding.CameraID)) || !ValidID(string(binding.StreamID)) || !ValidID(string(binding.PhysicalID)) || seen[binding.CameraID] ||
			err != nil || !address.Is4() || !address.IsPrivate() || address.String() != binding.Address || devices[binding.Identity] ||
			!archiveIdentity.MatchString(binding.Identity) || binding.OwnerPassword == "" || secretErr != nil || len(binding.Replay) == 0 {
			return invalid()
		}
		seen[binding.CameraID] = true
		devices[binding.Identity] = true
		for _, login := range binding.Replay {
			if !ValidLogin(login) {
				return invalid()
			}
		}
	}
	return nil
}
