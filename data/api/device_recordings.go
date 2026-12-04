package api

import (
	"time"

	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
)

const DeviceRecordingOrigin = "camera"

type DeviceRecordingQuery struct {
	From   time.Time
	To     time.Time
	Offset int
	Cursor string
}

func (q DeviceRecordingQuery) Validate() error {
	if q.From.IsZero() || !q.From.Before(q.To) || q.To.Sub(q.From) > 24*time.Hour || q.Offset < 0 || q.Offset > 5000 ||
		q.Cursor != "" && (len(q.Cursor) != 32 || q.Offset != 0) {
		return cs.NewError(cs.CodeInvalidArgument, nil)
	}
	return nil
}

type DeviceRecording struct {
	ID        string      `json:"id"`
	Origin    string      `json:"origin"`
	CameraID  cs.CameraID `json:"camera_id"`
	StartedAt time.Time   `json:"started_at"`
	EndedAt   time.Time   `json:"ended_at"`
}

type DeviceRecordingList struct {
	Recordings []DeviceRecording `json:"recordings"`
	NextOffset *int              `json:"next_offset,omitempty"`
	NextCursor string            `json:"next_cursor,omitempty"`
}
