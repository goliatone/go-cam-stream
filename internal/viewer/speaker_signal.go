package viewer

import (
	"context"
	"time"

	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
	"github.com/pion/webrtc/v4"
	"github.com/pion/webrtc/v4/pkg/media"
)

// testSignal negotiates the same send-only track used by ordinary talk. It
// emits a fixed low-level signal for 1.5 seconds and leaves cleanup to its owner.
func (s *TalkService) testSignal(ctx context.Context, binding SpeakerBinding) (cs.TalkMedia, error) {
	engine := &webrtc.MediaEngine{}
	codec := webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypePCMA, ClockRate: 8000, Channels: 1}
	if err := engine.RegisterCodec(webrtc.RTPCodecParameters{RTPCodecCapability: codec, PayloadType: 8}, webrtc.RTPCodecTypeAudio); err != nil {
		return nil, signalingFailure()
	}
	settings := webrtc.SettingEngine{}
	settings.SetIncludeLoopbackCandidate(true)
	peer, err := webrtc.NewAPI(webrtc.WithMediaEngine(engine), webrtc.WithSettingEngine(settings)).NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		return nil, signalingFailure()
	}
	defer peer.Close()
	track, err := webrtc.NewTrackLocalStaticSample(codec, "test", "speaker")
	if err != nil {
		return nil, signalingFailure()
	}
	if _, err = peer.AddTransceiverFromTrack(track, webrtc.RTPTransceiverInit{Direction: webrtc.RTPTransceiverDirectionSendonly}); err != nil {
		return nil, signalingFailure()
	}
	connected := make(chan struct{}, 1)
	peer.OnConnectionStateChange(func(state webrtc.PeerConnectionState) {
		if state == webrtc.PeerConnectionStateConnected {
			select {
			case connected <- struct{}{}:
			default:
			}
		}
	})
	offer, err := peer.CreateOffer(nil)
	if err != nil {
		return nil, signalingFailure()
	}
	gather := webrtc.GatheringCompletePromise(peer)
	if err = peer.SetLocalDescription(offer); err != nil {
		return nil, signalingFailure()
	}
	select {
	case <-gather:
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	link, answer, err := s.open(ctx, binding, peer.LocalDescription().SDP)
	if err != nil {
		return link, err
	}
	if err = peer.SetRemoteDescription(webrtc.SessionDescription{Type: webrtc.SDPTypeAnswer, SDP: answer}); err != nil {
		return link, signalingFailure()
	}
	select {
	case <-connected:
	case <-link.Done():
		return link, signalingFailure()
	case <-ctx.Done():
		return link, ctx.Err()
	}
	const length = 160
	var data [length]byte
	for i := range data {
		if i%16 < 8 {
			data[i] = 0xe0
		} else {
			data[i] = 0x60
		}
	}
	const interval = 20 * time.Millisecond
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for i := 0; i < 75; i++ {
		select {
		case <-ctx.Done():
			return link, ctx.Err()
		case <-link.Done():
			return link, signalingFailure()
		case <-ticker.C:
			if err = track.WriteSample(media.Sample{Data: data[:], Duration: interval}); err != nil {
				return link, signalingFailure()
			}
		}
	}
	return link, nil
}

func signalingFailure() error { return cs.NewError(cs.CodeSignalingFailed, nil) }
