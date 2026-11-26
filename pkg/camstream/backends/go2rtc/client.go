package go2rtc

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/goliatone/go-cam-stream/pkg/camstream"
)

func (b *Backend) request(ctx context.Context, w *worker, method, path string, body []byte) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, method, w.endpoint()+path, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/sdp")
	}
	res, err := b.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close() //nolint:errcheck // Response is bounded/read below; Close cannot alter the observed result.
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return nil, failure(camstream.CodeBackendUnavailable, nil)
	}
	out, err := io.ReadAll(io.LimitReader(res.Body, (1<<20)+1))
	if err != nil {
		return nil, err
	}
	if len(out) > 1<<20 {
		return nil, failure(camstream.CodeBackendUnavailable, nil)
	}
	return out, nil
}

type connection struct {
	ID       uint64 `json:"id"`
	Format   string `json:"format_name"`
	Received uint64 `json:"bytes_recv"`
	Sent     uint64 `json:"bytes_send"`
}
type observation struct {
	Producers []connection `json:"producers"`
	Consumers []connection `json:"consumers"`
}

func (o observation) received() uint64 {
	var n uint64
	for _, p := range o.Producers {
		n += p.Received
	}
	return n
}
func (o observation) viewer() (uint64, bool) {
	for _, c := range o.Consumers {
		if (c.Format == "webrtc" || c.Format == "webrtc/whep") && c.ID != 0 {
			return c.Sent, true
		}
	}
	return 0, false
}
func (b *Backend) observe(ctx context.Context, w *worker) (observation, error) {
	var out observation
	if w.dead() || b.listenersOwned(w) != nil {
		return out, failure(camstream.CodeBackendUnavailable, nil)
	}
	body, err := b.request(ctx, w, http.MethodGet, "/api/streams?src=stream", nil)
	if err != nil {
		return out, err
	}
	err = json.Unmarshal(body, &out)
	return out, err
}

// ingestFailure is called after a successful observation has verified the
// ingest worker owns its listener. Log text stays inside the adapter.
func (b *Backend) ingestFailure(ctx context.Context, s *source, started time.Time) camstream.ErrorCode {
	endpoint, err := url.Parse(s.input.URL)
	if err != nil || (endpoint.Scheme != "rtsp" && endpoint.Scheme != "kasa") {
		return camstream.CodeSourceUnavailable
	}
	logs, err := b.request(ctx, s.ingest, http.MethodGet, "/api/log", nil)
	if err != nil {
		return camstream.CodeSourceUnavailable
	}
	return classifyIngestFailure(logs, endpoint, started.UnixMilli())
}

// Version 1.9.15 writes newline-delimited JSON with Unix millisecond times.
// Accept fresh errors emitted by the ingest relay and project only known codes.
func classifyIngestFailure(logs []byte, endpoint *url.URL, startedMillis int64) camstream.ErrorCode {
	for len(logs) > 0 {
		var line []byte
		line, logs, _ = bytes.Cut(logs, []byte{'\n'})
		var entry struct {
			Level   string `json:"level"`
			Message string `json:"message"`
			Stream  string `json:"stream"`
			Error   string `json:"error"`
			Time    int64  `json:"time"`
		}
		if json.Unmarshal(line, &entry) != nil || entry.Level != "error" || entry.Message != "[rtsp]" || entry.Stream != "stream" || entry.Time < startedMillis {
			continue
		}
		detail, ok := strings.CutPrefix(entry.Error, "streams: ")
		if !ok {
			continue
		}
		switch endpoint.Scheme {
		case "rtsp":
			if detail == "wrong user/pass" || detail == "user/pass not provided" {
				return camstream.CodeAuthenticationFailed
			}
		case "kasa":
			detail = kasaRequestFailure(detail, endpoint)
			switch detail {
			case "remote error: tls: handshake failure",
				"remote error: tls: protocol version not supported",
				"tls: first record does not look like a TLS handshake",
				"net/http: TLS handshake timeout":
				return camstream.CodeCameraTLSFailed
			}
		default:
			continue
		}
		reason, matched := strings.CutPrefix(detail, "dial tcp "+endpoint.Host+": connect: ")
		if matched {
			switch reason {
			case "no route to host", "network is unreachable", "connection refused", "permission denied", "operation not permitted":
				return camstream.CodeCameraUnreachable
			}
		}
	}
	return camstream.CodeSourceUnavailable
}

// The pinned Kasa client rewrites its stream URL to HTTPS. Go's url.Error
// includes that request URL, potentially with userinfo. Match its destination
// and keep the URL and error text inside this adapter.
func kasaRequestFailure(detail string, endpoint *url.URL) string {
	request, ok := strings.CutPrefix(detail, `Get "`)
	if !ok {
		return ""
	}
	rawURL, reason, ok := strings.Cut(request, `": `)
	if !ok {
		return ""
	}
	target, err := url.Parse(rawURL)
	if err != nil || target.Scheme != "https" || target.Host != endpoint.Host || target.EscapedPath() != endpoint.EscapedPath() || target.RawQuery != endpoint.RawQuery {
		return ""
	}
	return reason
}
