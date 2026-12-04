// Package tapoarchive owns the read-only local C260 archive protocol worker.
package tapoarchive

import (
	"bytes"
	"context"
	_ "embed"
	"encoding/json"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/goliatone/go-cam-stream/config"
	"github.com/goliatone/go-cam-stream/data/api"
	"github.com/goliatone/go-cam-stream/internal/viewer"
	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
	"github.com/goliatone/go-secrets"
)

//go:embed worker.py
var worker string

type adapter struct {
	python, ffmpeg, address, identity string
	password                          secrets.Reference
	resolver                          viewer.SecretResolver
	mu                                sync.Mutex
	retryAfter                        time.Time
}

func Bindings(cfg config.DeviceRecordings, resolver viewer.SecretResolver) ([]viewer.DeviceRecordingBinding, error) {
	bindings := make([]viewer.DeviceRecordingBinding, 0, len(cfg.Tapo))
	for _, entry := range cfg.Tapo {
		ref, err := secrets.ParseReference(entry.OwnerPassword)
		if err != nil || resolver == nil || ref.Scheme() != "env" {
			return nil, cs.NewError(cs.CodeInvalidArgument, nil)
		}
		bindings = append(bindings, viewer.DeviceRecordingBinding{
			Ref: api.StreamRef{CameraID: entry.CameraID, StreamID: entry.StreamID}, PhysicalID: entry.PhysicalID,
			Address: entry.Address, Replay: entry.Replay, Adapter: &adapter{
				python: cfg.Python, ffmpeg: cfg.FFmpeg, address: entry.Address,
				identity: entry.Identity, password: ref, resolver: resolver,
			},
		})
	}
	return bindings, nil
}

// SpeakerCheck uses the same read-only local identity check as the archive.
func SpeakerCheck(python string, cfg config.TapoSpeaker, resolver viewer.SecretResolver) (func(context.Context) error, error) {
	ref, err := secrets.ParseReference(cfg.OwnerPassword)
	if err != nil || ref.Scheme() != "env" || resolver == nil {
		return nil, cs.NewError(cs.CodeInvalidArgument, nil)
	}
	a := &adapter{python: python, address: cfg.Address, identity: cfg.Identity, password: ref, resolver: resolver}
	return func(ctx context.Context) error {
		_, err := a.run(ctx, request{Operation: "identify"})
		return err
	}, nil
}

type request struct {
	Operation string    `json:"operation"`
	Address   string    `json:"address"`
	Identity  string    `json:"identity"`
	Password  []byte    `json:"password"`
	Directory string    `json:"directory,omitempty"`
	From      int64     `json:"from"`
	To        int64     `json:"to"`
	Offset    int       `json:"offset"`
	Limit     int       `json:"limit"`
	AsOf      int64     `json:"as_of,omitempty"`
	Before    *[2]int64 `json:"before,omitempty"`
	Enabled   *bool     `json:"enabled,omitempty"`
}

type response struct {
	Privacy      config.PrivacyPhase `json:"privacy"`
	Error        string              `json:"error"`
	RetrySeconds int                 `json:"retry_seconds"`
	Recordings   []struct {
		Start int64 `json:"start"`
		End   int64 `json:"end"`
	} `json:"recordings"`
}

func ceilSecond(t time.Time) int64 {
	seconds := t.Unix()
	if t.Nanosecond() != 0 {
		seconds++
	}
	return seconds
}

func (a *adapter) List(ctx context.Context, search viewer.DeviceRecordingSearch, limit int) ([]viewer.DeviceRecordingEntry, error) {
	window := api.DeviceRecordingQuery{From: search.From, To: search.To, Offset: search.Offset}
	if window.Validate() != nil || search.AsOf.IsZero() || limit < 1 || limit > 51 {
		return nil, cs.NewError(cs.CodeInvalidArgument, nil)
	}
	query := request{Operation: "list", From: ceilSecond(search.From), To: ceilSecond(search.To),
		AsOf: search.AsOf.Unix(), Offset: search.Offset, Limit: limit}
	if search.Before != nil {
		query.Before = &[2]int64{search.Before.StartedAt.Unix(), search.Before.EndedAt.Unix()}
	}
	result, err := a.run(ctx, query)
	if err != nil {
		return nil, err
	}
	if len(result.Recordings) > limit {
		return nil, cs.NewError(cs.CodeSourceUnavailable, nil)
	}
	entries := make([]viewer.DeviceRecordingEntry, 0, len(result.Recordings))
	for _, entry := range result.Recordings {
		entries = append(entries, viewer.DeviceRecordingEntry{
			Token:     strconv.FormatInt(entry.Start, 10) + "-" + strconv.FormatInt(entry.End, 10),
			StartedAt: time.Unix(entry.Start, 0).UTC(), EndedAt: time.Unix(entry.End, 0).UTC(),
		})
	}
	return entries, nil
}

func (a *adapter) Open(ctx context.Context, token string) (io.ReadSeekCloser, error) {
	from, to, ok := strings.Cut(token, "-")
	start, firstErr := strconv.ParseInt(from, 10, 64)
	end, lastErr := strconv.ParseInt(to, 10, 64)
	if !ok || firstErr != nil || lastErr != nil || start < 946684800 || end <= start || end-start > 60 || end > time.Now().Unix() {
		return nil, cs.NewError(cs.CodeSourceUnavailable, nil)
	}
	directory, err := os.MkdirTemp("", "camstream-archive-")
	if err != nil {
		return nil, api.ManagementFailure(api.CodeStorageUnavailable)
	}
	var file *os.File
	defer func() {
		if file == nil {
			_ = os.RemoveAll(directory)
		}
	}()
	if _, err = a.run(ctx, request{Operation: "replay", From: start, To: end, Directory: directory}); err != nil {
		return nil, err
	}
	input := filepath.Join(directory, "recording.ts")
	output := filepath.Join(directory, "recording.mp4")
	command := exec.CommandContext(ctx, a.ffmpeg, "-nostdin", "-v", "error", "-threads", "2", "-filter_threads", "2",
		"-i", input, "-t", strconv.FormatInt(end-start, 10), "-map", "0:v:0", "-map", "0:a:0?",
		"-vf", `scale=-2:min(ih\,720)`, "-c:v", "libx264", "-threads", "2", "-pix_fmt", "yuv420p", "-preset", "veryfast",
		"-maxrate", "4M", "-bufsize", "8M", "-c:a", "aac", "-movflags", "+faststart", output)
	if err = command.Run(); err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, cs.NewError(cs.CodeSourceUnavailable, nil)
	}
	file, err = os.Open(output)
	if err != nil {
		return nil, api.ManagementFailure(api.CodeStorageUnavailable)
	}
	// The file descriptor owns the playback bytes. Unlink temporary media
	// now so client cancellation cannot leave a delivered recording on disk.
	if err = os.RemoveAll(directory); err != nil {
		_ = file.Close()
		file = nil
		return nil, api.ManagementFailure(api.CodeStorageUnavailable)
	}
	return file, nil
}

func (a *adapter) run(ctx context.Context, request request) (response, error) {
	var result response
	a.mu.Lock()
	wait := time.Now().Before(a.retryAfter)
	a.mu.Unlock()
	if wait {
		return result, cs.NewError(cs.CodeCameraBusy, nil)
	}
	secret, err := a.resolver.Resolve(ctx, a.password)
	if err != nil || secret.Len() == 0 || secret.Len() > 2048 || secret.Expired(time.Now()) {
		secret.Destroy()
		return result, cs.NewError(cs.CodeAuthenticationFailed, nil)
	}
	defer secret.Destroy()
	request.Address, request.Identity, request.Password = a.address, a.identity, secret.Bytes()
	input, err := json.Marshal(request)
	if err != nil {
		return result, cs.NewError(cs.CodeInternal, nil)
	}
	defer clear(input)
	var stdout limitedResponse
	command := exec.CommandContext(ctx, a.python, "-I", "-B", "-c", worker)
	command.WaitDelay = 2 * time.Second
	command.Stdin, command.Stdout = bytes.NewReader(input), &stdout
	command.Env = []string{"PATH=" + filepath.Dir(a.ffmpeg) + ":/usr/bin:/bin", "TZ=UTC", "TMPDIR=" + os.TempDir()}
	if err = command.Run(); err != nil || json.Unmarshal(stdout.buffer.Bytes(), &result) != nil {
		if ctx.Err() != nil {
			return result, ctx.Err()
		}
		return result, cs.NewError(cs.CodeBackendUnavailable, nil)
	}
	if result.RetrySeconds > 0 {
		a.mu.Lock()
		a.retryAfter = time.Now().Add(time.Duration(min(result.RetrySeconds, 7200)) * time.Second)
		a.mu.Unlock()
	}
	switch result.Error {
	case "":
		return result, nil
	case "storage_unavailable":
		return result, api.ManagementFailure(api.CodeStorageUnavailable)
	case "identity_unverified":
		return result, api.ManagementFailure(api.CodeIdentityUnverified)
	case "camera_busy", "capacity_exceeded", "authentication_failed", "backend_unavailable", "unsupported_capability":
		return result, cs.NewError(cs.ErrorCode(result.Error), nil)
	default:
		return result, cs.NewError(cs.CodeSourceUnavailable, nil)
	}
}

type limitedResponse struct{ buffer bytes.Buffer }

func (out *limitedResponse) Write(data []byte) (int, error) {
	if len(data) > 8192-out.buffer.Len() {
		return 0, io.ErrShortWrite
	}
	return out.buffer.Write(data)
}
