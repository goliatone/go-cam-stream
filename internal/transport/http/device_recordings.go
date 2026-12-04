package httptransport

import (
	"context"
	"io"
	"net/url"
	"strconv"
	"time"

	"github.com/goliatone/go-admin/admin"
	"github.com/goliatone/go-cam-stream/data/api"
	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
	router "github.com/goliatone/go-router"
)

func (h Routes) registerDeviceRecordings(r admin.AdminRouter) {
	service := h.Management.DeviceRecordings
	if service == nil {
		return
	}
	const path = "/api/cameras/:camera_id/device-recordings"
	r.Get(path, func(c router.Context) error {
		hc, ok := c.(router.HTTPContext)
		if !ok {
			return managementResult(c, nil, cs.NewError(cs.CodeInternal, nil))
		}
		hc.Response().Header().Set("Cache-Control", "private, no-store")
		query, err := parseDeviceRecordingQuery(hc.Request().URL.RawQuery)
		if err != nil {
			return managementResult(c, nil, err)
		}
		out, err := service.List(c.Context(), camera(c), query)
		return managementResult(c, out, err)
	})
	media := func(c router.Context) error {
		hc, ok := c.(router.HTTPContext)
		if !ok {
			return managementResult(c, nil, cs.NewError(cs.CodeInternal, nil))
		}
		err := service.Replay(c.Context(), camera(c), c.Param("recording_id"), func(ctx context.Context, started time.Time, content io.ReadSeeker) error {
			return servePrivateMP4(hc, ctx, started, content)
		})
		if err != nil {
			return managementResult(c, nil, err)
		}
		return nil
	}
	r.Get(path+"/:recording_id/media", media)
	r.Head(path+"/:recording_id/media", media)
}

func parseDeviceRecordingQuery(raw string) (api.DeviceRecordingQuery, error) {
	query := api.DeviceRecordingQuery{}
	bad := cs.NewError(cs.CodeInvalidArgument, nil)
	if len(raw) > 256 {
		return query, bad
	}
	values, err := url.ParseQuery(raw)
	if err != nil || len(values["from"]) != 1 || len(values["to"]) != 1 {
		return query, bad
	}
	for name, entries := range values {
		if len(entries) != 1 || name != "from" && name != "to" && name != "offset" && name != "cursor" {
			return query, bad
		}
	}
	query.From, err = time.Parse(time.RFC3339, values.Get("from"))
	if err != nil {
		return query, bad
	}
	query.To, err = time.Parse(time.RFC3339, values.Get("to"))
	if err != nil {
		return query, bad
	}
	if values.Has("offset") {
		query.Offset, err = strconv.Atoi(values.Get("offset"))
		if err != nil {
			return query, bad
		}
	}
	if values.Has("cursor") {
		query.Cursor = values.Get("cursor")
		if query.Cursor == "" || values.Has("offset") {
			return query, bad
		}
	}
	return query, query.Validate()
}
