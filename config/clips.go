package config

import (
	"slices"

	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
)

// ClipAccess adds startup policy for either a configured or managed camera.
// The application still requires view access on the requested stream.
type ClipAccess struct {
	CameraID cs.CameraID `koanf:"camera_id"`
	Capture  []string    `koanf:"capture"`
	Replay   []string    `koanf:"replay"`
}

func ClipGrantMap(entries []ClipAccess) (map[cs.CameraID]ActionGrants, error) {
	out := make(map[cs.CameraID]ActionGrants, len(entries))
	for _, entry := range entries {
		if !ValidID(string(entry.CameraID)) || out[entry.CameraID] != nil || len(entry.Capture)+len(entry.Replay) == 0 {
			return nil, invalid()
		}
		grants := ActionGrants{ActionCaptureClips: slices.Clone(entry.Capture), ActionReplayMedia: slices.Clone(entry.Replay)}
		for _, logins := range grants {
			for _, login := range logins {
				if !ValidLogin(login) {
					return nil, invalid()
				}
			}
		}
		out[entry.CameraID] = grants
	}
	return out, nil
}
