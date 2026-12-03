package go2rtc

import (
	"context"
	"io"
	"mime"
	"net/http"
	"net/http/httptrace"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/goliatone/go-cam-stream/pkg/camstream"
)

var _ camstream.ClipSource = (*Backend)(nil)

// WriteClip borrows a running ingest worker. It never starts a producer or
// changes any viewer reservation. A last-viewer close interrupts the capture.
func (b *Backend) WriteClip(ctx context.Context, key camstream.SourceKey, limit time.Duration, dst io.Writer) (err error) {
	if limit < time.Second || limit > time.Minute || dst == nil {
		return failure(camstream.CodeInvalidArgument, nil)
	}
	s, w, err := b.admitClip(ctx, key)
	if err != nil {
		return err
	}
	defer func() {
		if cleanupErr := b.finishClip(s, w); cleanupErr != nil {
			err = cleanupErr
		}
	}()

	// Keep the source locked until the new TCP connection is pinned. Do not
	// hold its gate while the MP4 muxer waits for a keyframe or sends media.
	unlock := sync.OnceFunc(func() { leave(s) })
	transport := &http.Transport{DisableKeepAlives: true}
	client := &http.Client{Transport: transport, CheckRedirect: b.client.CheckRedirect, Timeout: limit + 2*time.Second}
	trace := &httptrace.ClientTrace{GotConn: func(httptrace.GotConnInfo) { unlock() }}
	request, err := http.NewRequestWithContext(httptrace.WithClientTrace(ctx, trace), http.MethodGet,
		w.endpoint()+"/api/stream.mp4?src=stream&video=h264&audio=aac&duration="+strconv.Itoa(int(limit.Seconds())+1), nil)
	if err != nil {
		unlock()
		return failure(camstream.CodeInternal, nil)
	}
	response, err := client.Do(request)
	unlock()
	if err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return failure(camstream.CodeStreamUnavailable, nil)
	}
	defer response.Body.Close() //nolint:errcheck // Detachment is checked against the worker after the body is closed.
	mediaType, params, parseErr := mime.ParseMediaType(response.Header.Get("Content-Type"))
	if parseErr != nil || response.StatusCode != http.StatusOK || mediaType != "video/mp4" || !strings.Contains(params["codecs"], "avc1.") {
		return failure(camstream.CodeUnsupported, nil)
	}
	_, err = io.Copy(dst, response.Body)
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if err != nil {
		return err
	}
	// A normal capture ends on the caller's Stop or duration deadline.
	return failure(camstream.CodeStreamUnavailable, nil)
}

func (b *Backend) admitClip(ctx context.Context, key camstream.SourceKey) (*source, *worker, error) {
	s, err := b.getSource(key)
	if err != nil {
		return nil, nil, err
	}
	if err = enter(ctx, s); err != nil {
		return nil, nil, err
	}
	w := s.ingest
	if w == nil || s.received == 0 || len(s.sessions) == 0 || s.fault != "" || s.unknown || s.removed {
		leave(s)
		return nil, nil, failure(camstream.CodeStreamUnavailable, nil)
	}
	if s.clipWorker == w {
		leave(s)
		return nil, nil, failure(camstream.CodeConflict, nil)
	}
	if w.dead() || b.listenersOwned(w) != nil {
		leave(s)
		return nil, nil, failure(camstream.CodeBackendUnavailable, nil)
	}
	s.clipWorker = w
	return s, w, nil
}

func (b *Backend) finishClip(s *source, w *worker) error {
	ctx, cancel := b.cleanupContext()
	defer cancel()
	for {
		if err := enter(ctx, s); err != nil {
			return failure(camstream.CodeCleanupIncomplete, nil)
		}
		if s.ingest != w {
			if s.clipWorker == w {
				s.clipWorker = nil
			}
			leave(s)
			return failure(camstream.CodeStreamUnavailable, nil)
		}
		seen, err := b.observe(ctx, w)
		if err == nil {
			attached := false
			for _, consumer := range seen.Consumers {
				attached = attached || consumer.Format == "mp4"
			}
			if !attached {
				if s.clipWorker == w {
					s.clipWorker = nil
				}
				leave(s)
				return nil
			}
		}
		leave(s)
		if pause(ctx, b.cfg.PollInterval) != nil {
			return failure(camstream.CodeCleanupIncomplete, nil)
		}
	}
}
