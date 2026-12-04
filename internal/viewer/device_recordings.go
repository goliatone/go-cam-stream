package viewer

import (
	"cmp"
	"context"
	"io"
	"slices"
	"sync"
	"time"

	"github.com/goliatone/go-cam-stream/config"
	"github.com/goliatone/go-cam-stream/data/api"
	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
)

const (
	deviceRecordingPageSize = 50
	deviceRecordingRefLimit = 1024
	deviceRecordingRefTTL   = 10 * time.Minute
	deviceRecordingTimeout  = 2 * time.Minute
	deviceRecordingMaxBytes = 64 << 20
)

// DeviceRecordingAdapter represents an independently verified device archive.
// List returns entries in descending (start, end, token) order, honoring the
// start-time window, exclusive continuation, offset and limit.
// Open returns a bounded MP4 from the supplied device token. Both methods must
// honor cancellation, leaving no camera session or worker behind.
type DeviceRecordingAdapter interface {
	List(context.Context, DeviceRecordingSearch, int) ([]DeviceRecordingEntry, error)
	Open(context.Context, string) (io.ReadSeekCloser, error)
}

type DeviceRecordingEntry struct {
	Token     string
	StartedAt time.Time
	EndedAt   time.Time
}

type DeviceRecordingSearch struct {
	From, To time.Time
	AsOf     time.Time // Fixed when the browse session begins.
	Before   *DeviceRecordingEntry
	Offset   int // Legacy offset, used only without a continuation.
}

func (e DeviceRecordingEntry) Compare(other DeviceRecordingEntry) int {
	return cmp.Or(e.StartedAt.Compare(other.StartedAt), e.EndedAt.Compare(other.EndedAt), cmp.Compare(e.Token, other.Token))
}

// DeviceRecordingBinding pins a verified archive and its independent replay
// grants to one catalog source.
type DeviceRecordingBinding struct {
	Ref        api.StreamRef
	Source     cs.SourceKey
	PhysicalID cs.PhysicalCameraID
	Address    string
	Replay     []string
	Adapter    DeviceRecordingAdapter
}

type deviceRecordingRef struct {
	metadata api.DeviceRecording
	token    string
	expires  time.Time
	cursor   *deviceRecordingCursor
}

type deviceRecordingCursor struct {
	from, to, asOf time.Time
	login          string
}

type DeviceRecordingService struct {
	viewer   *CameraService
	bindings map[cs.CameraID]DeviceRecordingBinding
	mu       sync.Mutex
	refs     map[string]deviceRecordingRef
	order    [deviceRecordingRefLimit]string
	next     int
	busy     map[config.ControlDeviceKey]bool
}

// RegisterDeviceRecordings is called during host construction before routing.
func (s *CameraService) RegisterDeviceRecordings(bindings []DeviceRecordingBinding) (*DeviceRecordingService, error) {
	if len(bindings) == 0 {
		return nil, nil
	}
	recordings := &DeviceRecordingService{
		viewer: s, bindings: make(map[cs.CameraID]DeviceRecordingBinding, len(bindings)),
		refs: make(map[string]deviceRecordingRef), busy: make(map[config.ControlDeviceKey]bool),
	}
	for _, item := range bindings {
		if !config.ValidID(string(item.Ref.CameraID)) || !config.ValidID(string(item.Ref.StreamID)) ||
			(item.Source == "" && (item.PhysicalID == "" || item.Address == "")) ||
			item.Adapter == nil || len(item.Replay) == 0 || recordings.bindings[item.Ref.CameraID].Adapter != nil {
			return nil, invalid()
		}
		for _, login := range item.Replay {
			if !config.ValidLogin(login) {
				return nil, invalid()
			}
		}
		item.Replay = slices.Clone(item.Replay)
		recordings.bindings[item.Ref.CameraID] = item
	}
	s.deviceRecordings = recordings
	return recordings, nil
}

func (b DeviceRecordingBinding) allowed(state *catalogSnapshot, login string) bool {
	ref := b.Ref
	camera := state.cameras[ref.CameraID]
	source := camera.Sources[ref.StreamID]
	matched := source != "" && (b.Source == source || b.Source == "" && camera.Camera.PhysicalID == b.PhysicalID && camera.PlaybackAddress().Host == b.Address)
	return b.Adapter != nil && slices.Contains(b.Replay, login) &&
		state.access[login][scope{ref.CameraID, ref.StreamID}].view && matched
}

func (s *DeviceRecordingService) List(ctx context.Context, camera cs.CameraID, query api.DeviceRecordingQuery) (api.DeviceRecordingList, error) {
	out := api.DeviceRecordingList{Recordings: []api.DeviceRecording{}}
	if err := query.Validate(); err != nil {
		return out, err
	}
	if query.Cursor != "" && !clipIDPattern.MatchString(query.Cursor) {
		return out, invalid()
	}
	binding := s.bindings[camera]
	err := s.run(ctx, binding, func(ctx context.Context, _ func() bool) error {
		login := principal(ctx)
		search := DeviceRecordingSearch{From: query.From, To: query.To, AsOf: time.Now(), Offset: query.Offset}
		if query.Cursor != "" {
			s.mu.Lock()
			ref := s.refs[query.Cursor]
			s.mu.Unlock()
			if ref.cursor == nil || ref.metadata.CameraID != camera || ref.cursor.login != login ||
				!ref.cursor.from.Equal(query.From) || !ref.cursor.to.Equal(query.To) || !search.AsOf.Before(ref.expires) {
				return invalid()
			}
			search.AsOf = ref.cursor.asOf
			search.Before = &DeviceRecordingEntry{Token: ref.token, StartedAt: ref.metadata.StartedAt, EndedAt: ref.metadata.EndedAt}
		}
		entries, err := binding.Adapter.List(ctx, search, deviceRecordingPageSize+1)
		if err != nil {
			return err
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		if !validDeviceRecordingPage(entries, search) {
			return cs.NewError(cs.CodeSourceUnavailable, nil)
		}
		var cursor *deviceRecordingCursor
		if len(entries) > deviceRecordingPageSize {
			entries = entries[:deviceRecordingPageSize]
			cursor = &deviceRecordingCursor{from: search.From, to: search.To, asOf: search.AsOf, login: login}
			next := query.Offset + deviceRecordingPageSize
			if query.Cursor == "" && next <= 5000 {
				out.NextOffset = &next
			}
		}
		out.Recordings, err = s.issueReferences(camera, entries, cursor)
		if err == nil && cursor != nil {
			out.NextCursor = out.Recordings[len(out.Recordings)-1].ID
		}
		return err
	})
	return out, err
}

func validDeviceRecordingPage(entries []DeviceRecordingEntry, search DeviceRecordingSearch) bool {
	if len(entries) > deviceRecordingPageSize+1 {
		return false
	}
	seen := make(map[string]bool, len(entries))
	for i, item := range entries {
		if item.Token == "" || len(item.Token) > 512 || seen[item.Token] ||
			item.StartedAt.Before(search.From) || !item.StartedAt.Before(search.To) || !item.EndedAt.After(item.StartedAt) ||
			i > 0 && item.Compare(entries[i-1]) >= 0 || search.Before != nil && item.Compare(*search.Before) >= 0 {
			return false
		}
		seen[item.Token] = true
	}
	return true
}

func (s *DeviceRecordingService) issueReferences(camera cs.CameraID, entries []DeviceRecordingEntry, cursor *deviceRecordingCursor) ([]api.DeviceRecording, error) {
	out := make([]api.DeviceRecording, 0, len(entries))
	for _, entry := range entries {
		id := randomManagementID()
		if id == "" {
			return nil, cs.NewError(cs.CodeInternal, nil)
		}
		out = append(out, api.DeviceRecording{ID: id, CameraID: camera, Origin: api.DeviceRecordingOrigin, StartedAt: entry.StartedAt.UTC(), EndedAt: entry.EndedAt.UTC()})
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	expires := time.Now().Add(deviceRecordingRefTTL)
	for i, item := range out {
		delete(s.refs, s.order[s.next])
		s.order[s.next] = item.ID
		s.next = (s.next + 1) % len(s.order)
		ref := deviceRecordingRef{metadata: item, token: entries[i].Token, expires: expires}
		if i == len(out)-1 {
			ref.cursor = cursor
		}
		s.refs[item.ID] = ref
	}
	return out, nil
}

func (s *DeviceRecordingService) Replay(ctx context.Context, camera cs.CameraID, id string, deliver func(context.Context, time.Time, io.ReadSeeker) error) error {
	if !clipIDPattern.MatchString(id) || deliver == nil {
		return denied()
	}
	binding := s.bindings[camera]
	s.mu.Lock()
	ref, exists := s.refs[id]
	s.mu.Unlock()
	if !exists || ref.metadata.CameraID != camera || !time.Now().Before(ref.expires) {
		return denied()
	}
	ctx, cancel := context.WithDeadline(ctx, ref.expires)
	defer cancel()
	return s.run(ctx, binding, func(ctx context.Context, allowed func() bool) error {
		media, err := binding.Adapter.Open(ctx, ref.token)
		if err != nil {
			return err
		}
		if media == nil {
			return cs.NewError(cs.CodeSourceUnavailable, nil)
		}
		defer media.Close() //nolint:errcheck // The adapter owns the result and must close its resources.
		size, err := media.Seek(0, io.SeekEnd)
		if err != nil || size <= 0 || size > deviceRecordingMaxBytes {
			return cs.NewError(cs.CodeSourceUnavailable, nil)
		}
		if _, err = media.Seek(0, io.SeekStart); err != nil {
			return cs.NewError(cs.CodeSourceUnavailable, nil)
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		return deliver(ctx, ref.metadata.StartedAt, &replayReader{ctx: ctx, file: media, allowed: allowed})
	})
}

func (s *DeviceRecordingService) run(ctx context.Context, binding DeviceRecordingBinding, work func(context.Context, func() bool) error) error {
	login := principal(ctx)
	ctx, limit := context.WithTimeout(ctx, deviceRecordingTimeout)
	defer limit()
	return s.viewer.runAuthorizedDeviceWork(ctx, binding.Ref.CameraID, func(state *catalogSnapshot) bool {
		return binding.allowed(state, login)
	}, func(ctx context.Context) error {
		key := s.viewer.catalogState.Load().deviceKeys[binding.Ref.CameraID]
		if key == "" || ctx.Err() != nil {
			return denied()
		}
		s.mu.Lock()
		if len(s.busy) >= 4 || s.busy[key] {
			s.mu.Unlock()
			return cs.NewError(cs.CodeCapacityExceeded, nil)
		}
		s.busy[key] = true
		s.mu.Unlock()
		defer func() {
			s.mu.Lock()
			delete(s.busy, key)
			s.mu.Unlock()
		}()
		ctx, cancel := context.WithCancel(ctx)
		defer cancel()
		allowed := func() bool {
			if !binding.allowed(s.viewer.catalogState.Load(), login) {
				cancel()
				return false
			}
			return true
		}
		return work(ctx, allowed)
	})
}
