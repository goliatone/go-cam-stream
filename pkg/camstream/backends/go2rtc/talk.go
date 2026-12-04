package go2rtc

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/netip"
	"net/url"
	"os"
	"strings"
	"sync"
	"time"

	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
	"github.com/gorilla/websocket"
	"github.com/pion/sdp/v3"
)

var _ cs.TalkBackend = (*Backend)(nil)

type speakerMedia struct {
	backend *Backend
	worker  *worker
	ws      *websocket.Conn
	done    chan struct{}
	mu      sync.Mutex
}

type speakerEvent struct {
	Type  string          `json:"type"`
	Value json.RawMessage `json:"value"`
}

func (b *Backend) OpenTalk(ctx context.Context, address netip.Addr, owner []byte, offer string) (cs.TalkMedia, string, error) {
	if !address.Is4() || !address.IsPrivate() || len(owner) == 0 || len(owner) > 2048 || !cs.TalkAudioSDP(offer, "sendonly") {
		return nil, "", failure(cs.CodeInvalidArgument, nil)
	}
	if !b.isRunning() {
		return nil, "", failure(cs.CodeBackendUnavailable, nil)
	}
	source := (&url.URL{Scheme: "tapo", Host: net.JoinHostPort(address.String(), "8800"), User: url.User(string(owner))}).String()
	w, err := b.launchConfigured(ctx, false, func(w *worker) ([]byte, error) {
		data, err := b.workerConfig(w, Input{URL: source})
		if err != nil {
			return nil, err
		}
		defer clear(data)
		var config map[string]json.RawMessage
		if err = json.Unmarshal(data, &config); err != nil {
			return nil, err
		}
		config["app"] = json.RawMessage(`{"modules":["api","ws","streams","webrtc","tapo"]}`)
		delete(config, "rtsp")
		return json.Marshal(config)
	})
	if w == nil {
		return nil, "", err
	}
	link := &speakerMedia{backend: b, worker: w, done: make(chan struct{})}
	if err != nil {
		return link, "", err
	}
	dialer := websocket.Dialer{}
	conn, _, err := dialer.DialContext(ctx, "ws://"+strings.TrimPrefix(w.endpoint(), "http://")+"/api/ws?src=stream", nil)
	if err != nil {
		return link, "", failure(cs.CodeSignalingFailed, nil)
	}
	link.ws = conn
	unblock := context.AfterFunc(ctx, func() { _ = conn.Close() })
	ends, _ := ctx.Deadline()
	_ = conn.SetWriteDeadline(ends)
	_ = conn.SetReadDeadline(ends)
	conn.SetReadLimit(48 * 1024)
	if err = conn.WriteJSON(map[string]any{"type": "webrtc", "value": map[string]string{"type": "offer", "sdp": offer}}); err != nil {
		unblock()
		return link, "", failure(cs.CodeSignalingFailed, nil)
	}
	var event speakerEvent
	if err = conn.ReadJSON(&event); err != nil || event.Type != "webrtc" || !unblock() {
		unblock()
		return link, "", failure(cs.CodeSignalingFailed, nil)
	}
	var answer struct {
		Type string `json:"type"`
		SDP  string `json:"sdp"`
	}
	if json.Unmarshal(event.Value, &answer) != nil || answer.Type != "answer" || !cs.TalkAudioSDP(answer.SDP, "recvonly") {
		return link, "", failure(cs.CodeSignalingFailed, nil)
	}
	safe, err := speakerAnswer(answer.SDP, b.cfg.Network, w.candidateAddress, w.media)
	if err != nil {
		return link, "", failure(cs.CodeSignalingFailed, nil)
	}
	_ = conn.SetReadDeadline(time.Time{})
	go func() {
		defer close(link.done)
		for {
			if _, _, err := conn.ReadMessage(); err != nil {
				return
			}
		}
	}()
	// The worker has loaded the credential. Unlink configuration on the
	// successful path so its lifetime does not match that of the session.
	if err := os.Remove(w.dir + "/config.json"); err != nil {
		return link, "", failure(cs.CodeBackendUnavailable, nil)
	}
	return link, safe, nil
}

func (m *speakerMedia) Done() <-chan struct{} { return m.done }

func (m *speakerMedia) Stop(ctx context.Context) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.worker == nil {
		return nil
	}
	if m.ws != nil {
		_ = m.ws.Close()
	}
	if err := m.backend.stop(ctx, m.worker); err != nil {
		return err
	}
	m.worker = nil
	return nil
}

func speakerAnswer(raw, networks, host string, port int) (string, error) {
	var desc sdp.SessionDescription
	if err := desc.UnmarshalString(raw); err != nil {
		return "", err
	}
	filter := func(attrs []sdp.Attribute) []sdp.Attribute {
		out := attrs[:0]
		for _, attr := range attrs {
			switch attr.Key {
			case "candidate", "ice-options", "end-of-candidates":
				continue
			}
			out = append(out, attr)
		}
		return out
	}
	desc.Attributes = filter(desc.Attributes)
	m := desc.MediaDescriptions[0]
	m.Attributes = filter(m.Attributes)
	if networks != "tcp" {
		m.WithValueAttribute("candidate", candidate("1", "udp", host, port, ""))
	}
	if networks != "udp" {
		m.WithValueAttribute("candidate", candidate("2", "tcp", host, port, " tcptype passive"))
	}
	m.WithPropertyAttribute("end-of-candidates")
	data, err := desc.Marshal()
	return string(data), err
}

func candidate(foundation, network, host string, port int, extra string) string {
	return fmt.Sprintf("%s 1 %s 2130706431 %s %d typ host%s", foundation, network, host, port, extra)
}
