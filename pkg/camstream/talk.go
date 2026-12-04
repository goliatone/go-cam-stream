package camstream

import (
	"context"
	"net/netip"
	"strings"

	"github.com/pion/sdp/v3"
)

// TalkMedia owns a separate speaker worker. Stop can be retried if cleanup
// could not be confirmed. Done reports loss of its private signaling session.
type TalkMedia interface {
	Done() <-chan struct{}
	Stop(context.Context) error
}

// TalkBackend accepts only a host-resolved private device and owner secret.
// A returned media handle remains owned by the caller even when OpenTalk fails.
type TalkBackend interface {
	OpenTalk(context.Context, netip.Addr, []byte, string) (TalkMedia, string, error)
}

// TalkAudioSDP admits exactly one active audio section with a single direction
// and the static PCMA payload. The worker and peer both negotiate only that codec.
func TalkAudioSDP(raw, direction string) bool {
	if len(raw) == 0 || len(raw) > 32*1024 {
		return false
	}
	var session sdp.SessionDescription
	if session.UnmarshalString(raw) != nil || len(session.MediaDescriptions) != 1 {
		return false
	}
	media := session.MediaDescriptions[0]
	n := media.MediaName
	if n.Media != "audio" || n.Port.Value == 0 || strings.Join(n.Protos, "/") != "UDP/TLS/RTP/SAVPF" ||
		len(n.Formats) != 1 || n.Formats[0] != "8" {
		return false
	}
	count := 0
	var iceUser, icePassword, fingerprint, mux bool
	for _, attribute := range append(session.Attributes, media.Attributes...) {
		switch attribute.Key {
		case "ice-ufrag":
			iceUser = attribute.Value != ""
		case "ice-pwd":
			icePassword = attribute.Value != ""
		case "fingerprint":
			fingerprint = attribute.Value != ""
		case "rtcp-mux":
			mux = true
		case "sendonly", "recvonly", "sendrecv", "inactive":
			if attribute.Key != direction {
				return false
			}
			count++
		case "rtpmap":
			if len(attribute.Value) > 2 && attribute.Value[:2] == "8 " &&
				attribute.Value != "8 PCMA/8000" && attribute.Value != "8 PCMA/8000/1" {
				return false
			}
		}
	}
	return count == 1 && iceUser && icePassword && fingerprint && mux
}
