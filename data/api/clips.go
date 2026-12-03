package api

import (
	"time"

	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
)

const (
	StartClipCommand = "camera.clip.start.v1"
	StopClipCommand  = "camera.clip.stop.v1"
	MaxClipSeconds   = 60
)

type StartClipRequest struct {
	Mutation
	Seconds int `json:"seconds"`
}

type Clip struct {
	ID        string      `json:"id"`
	Origin    string      `json:"origin"`
	CameraID  cs.CameraID `json:"camera_id"`
	StreamID  cs.StreamID `json:"stream_id"`
	StartedAt time.Time   `json:"started_at"`
	ExpiresAt time.Time   `json:"expires_at"`
	Bytes     int64       `json:"bytes"`
}

type ClipList struct {
	Clips []Clip `json:"clips"`
}

type ClipState string

const (
	ClipRecording ClipState = "recording"
	ClipStopping  ClipState = "stopping"
	ClipSaved     ClipState = "saved"
	ClipFailed    ClipState = "failed"
)

type ClipCapture struct {
	ID        string      `json:"id"`
	CameraID  cs.CameraID `json:"camera_id"`
	StreamID  cs.StreamID `json:"stream_id"`
	State     ClipState   `json:"state"`
	StartedAt time.Time   `json:"started_at"`
	Deadline  time.Time   `json:"deadline"`
	ClipID    string      `json:"clip_id,omitempty"`
	ErrorCode string      `json:"error_code,omitempty"`
}
