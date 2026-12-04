package httptransport

import (
	"context"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/goliatone/go-admin/admin"
	"github.com/goliatone/go-cam-stream/data/api"
	"github.com/goliatone/go-cam-stream/internal/viewer"
	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
	router "github.com/goliatone/go-router"
)

func (h Routes) registerClips(r admin.AdminRouter) {
	service := h.Management.Clips
	if service == nil {
		return
	}
	const cameraPath = "/api/cameras/:camera_id"
	const captures = cameraPath + "/clip-captures"
	const clips = cameraPath + "/clips"
	r.Post(cameraPath+"/streams/:stream_id/clip-captures", func(c router.Context) error {
		if !h.Ready() {
			return replyError(c, cs.NewError(cs.CodeBackendUnavailable, nil))
		}
		var request api.StartClipRequest
		if err := decodeManagement(c, &request); err != nil {
			return managementResult(c, nil, err)
		}
		return h.managementDispatch(c, api.StartClipCommand, viewer.StartClip{Camera: camera(c), Stream: stream(c), Request: request})
	})
	r.Get(captures+"/:capture_id", func(c router.Context) error {
		result, err := service.Capture(c.Context(), camera(c), c.Param("capture_id"), false)
		return managementResult(c, result, err)
	})
	r.Post(captures+"/:capture_id/stop", func(c router.Context) error {
		if err := noBody(c); err != nil {
			return managementResult(c, nil, err)
		}
		return h.managementDispatch(c, api.StopClipCommand, viewer.StopClip{Camera: camera(c), Capture: c.Param("capture_id")})
	})
	r.Get(clips, func(c router.Context) error {
		result, err := service.List(c.Context(), camera(c))
		return managementResult(c, result, err)
	})
	media := func(c router.Context) error {
		hc, ok := c.(router.HTTPContext)
		if !ok {
			return replyError(c, cs.NewError(cs.CodeInternal, nil))
		}
		err := service.Play(c.Context(), camera(c), c.Param("clip_id"), func(ctx context.Context, info api.Clip, content io.ReadSeeker) error {
			return servePrivateMP4(hc, ctx, info.StartedAt, content)
		})
		if err != nil {
			return managementResult(c, nil, err)
		}
		return nil
	}
	r.Get(clips+"/:clip_id/media", media)
	r.Head(clips+"/:clip_id/media", media)
}

func servePrivateMP4(hc router.HTTPContext, ctx context.Context, started time.Time, content io.ReadSeeker) error {
	req, response := hc.Request().WithContext(ctx), hc.Response()
	if err := ctx.Err(); err != nil {
		return err
	}
	// Bound multipart amplification and serve HEAD and ordinary byte ranges
	// through the same authenticated route.
	ranges := req.Header.Values("Range")
	if len(ranges) > 1 || len(ranges) == 1 && strings.Contains(ranges[0], ",") {
		return cs.NewError(cs.CodeInvalidArgument, nil)
	}
	response.Header().Set("Content-Type", "video/mp4")
	response.Header().Set("Cache-Control", "private, no-store")
	controller := http.NewResponseController(response)
	defer controller.SetWriteDeadline(time.Time{}) //nolint:errcheck // The response is complete and legacy writers may not support deadlines.
	writer := &clipResponse{ResponseWriter: response, ctx: ctx, controller: controller}
	http.ServeContent(writer, req, "recording.mp4", started, content)
	if writer.interrupted || ctx.Err() != nil {
		// ServeContent may have declared a length. Abort an interrupted response
		// to avoid flushing buffered media after authorization ends.
		panic(http.ErrAbortHandler)
	}
	return nil
}

type clipResponse struct {
	http.ResponseWriter
	controller  *http.ResponseController
	ctx         context.Context
	interrupted bool
}

func (w *clipResponse) Write(p []byte) (int, error) {
	if err := w.ctx.Err(); err != nil {
		w.interrupted = true
		return 0, err
	}
	// Limit how long a slow client can hold an open, revoked media response.
	if err := w.controller.SetWriteDeadline(time.Now().Add(2 * time.Second)); err != nil && !errors.Is(err, http.ErrNotSupported) {
		w.interrupted = true
		return 0, err
	}
	return w.ResponseWriter.Write(p)
}
