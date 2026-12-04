package viewer

import (
	"context"
	"errors"
	"io"
	"os"
	"slices"
	"sync"
	"time"

	"github.com/goliatone/go-cam-stream/config"
	"github.com/goliatone/go-cam-stream/data/api"
	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
)

const (
	maxActiveClips  = 2
	maxCaptureJobs  = 512
	maxClipReaders  = 32
	captureJobTTL   = time.Hour
	clipReadTimeout = 2 * time.Minute
)

type ClipService struct {
	viewer    *CameraService
	recorder  cs.ClipSource
	grants    map[cs.CameraID]config.ActionGrants
	mu        sync.Mutex
	store     *clipStore
	runtime   context.Context
	running   bool
	cancel    context.CancelFunc
	jobs      map[string]*clipJob
	requests  map[clipOperation]*clipJob
	readers   map[string]int
	openReads int
	active    map[cs.SourceKey]bool
	workers   sync.WaitGroup
	done      chan struct{}
}

type clipOperation struct{ owner, key string }
type clipJob struct {
	public   api.ClipCapture
	op       clipOperation
	source   cs.SourceKey
	physical cs.PhysicalCameraID
	seconds  int
	stop     context.CancelFunc
	finished time.Time
}

func NewClipService(viewer *CameraService, recorder cs.ClipSource, grants map[cs.CameraID]config.ActionGrants) *ClipService {
	return &ClipService{
		viewer: viewer, recorder: recorder, grants: grants, jobs: map[string]*clipJob{}, requests: map[clipOperation]*clipJob{},
		active: map[cs.SourceKey]bool{}, readers: map[string]int{},
	}
}

// Open completes index recovery under installation ownership before requests.
func (s *ClipService) Open(ctx context.Context, directory, installation string) error {
	store, err := openClipStore(ctx, directory, installation)
	if err != nil {
		return err
	}
	if err = store.expire(ctx, time.Now(), s.readers); err != nil {
		return errors.Join(err, store.state.Close())
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.store = store
	s.runtime, s.cancel = context.WithCancel(ctx)
	s.running = true
	s.done = make(chan struct{})
	s.workers.Go(func() {
		ticks := time.NewTicker(time.Minute)
		defer ticks.Stop()
		for {
			select {
			case <-s.runtime.Done():
				return
			case now := <-ticks.C:
				s.mu.Lock()
				_ = s.store.expire(s.runtime, now, s.readers) //nolint:errcheck // Admission retries retention and returns its failure to the caller.
				s.expireJobs(now)
				s.mu.Unlock()
			}
		}
	})
	go func() {
		<-s.runtime.Done()
		s.mu.Lock()
		s.running = false
		s.mu.Unlock()
		s.workers.Wait()
		close(s.done)
	}()
	return nil
}

func (s *ClipService) Close(ctx context.Context) error {
	s.mu.Lock()
	done := s.done
	if s.cancel != nil {
		s.cancel()
	}
	s.mu.Unlock()
	if done == nil {
		return nil
	}
	select {
	case <-done:
	case <-ctx.Done():
		return cs.NewError(cs.CodeCleanupIncomplete, nil)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.store == nil {
		return nil
	}
	err := s.store.state.Close()
	s.store = nil
	return err
}

func (s *ClipService) expireJobs(now time.Time) {
	for id, job := range s.jobs {
		if !job.finished.IsZero() && now.Sub(job.finished) >= captureJobTTL {
			delete(s.jobs, id)
			delete(s.requests, job.op)
		}
	}
}

func clipCapacity() error { return cs.NewError(cs.CodeCapacityExceeded, nil) }

func (s *CameraService) clipAllowed(state *catalogSnapshot, login string, ref api.StreamRef, action config.CameraAction) bool {
	camera := state.cameras[ref.CameraID]
	return camera.Sources[ref.StreamID] != "" && state.access[login][scope{ref.CameraID, ref.StreamID}].view &&
		(camera.Actions.Allows(action, login) || s.clips != nil && s.clips.grants[ref.CameraID].Allows(action, login))
}

func (s *ClipService) Start(ctx context.Context, ref api.StreamRef, request api.StartClipRequest) (api.ClipCapture, error) {
	if err := ctx.Err(); err != nil {
		return api.ClipCapture{}, err
	}
	message := StartClip{Camera: ref.CameraID, Stream: ref.StreamID, Request: request}
	if err := message.Validate(); err != nil {
		return api.ClipCapture{}, err
	}
	login := principal(ctx)
	state := s.viewer.catalogState.Load()
	if !s.viewer.clipAllowed(state, login, ref, config.ActionCaptureClips) {
		return api.ClipCapture{}, denied()
	}
	if request.RuntimeEpoch != state.revision.RuntimeEpoch {
		return api.ClipCapture{}, api.ManagementFailure(api.CodeDraftLost)
	}
	op := clipOperation{login, request.OperationKey}
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.running || s.runtime.Err() != nil || s.store.bad {
		return api.ClipCapture{}, storageFailure()
	}
	now := time.Now().UTC()
	s.expireJobs(now)
	if prior := s.requests[op]; prior != nil {
		if prior.public.CameraID != ref.CameraID || prior.public.StreamID != ref.StreamID || prior.seconds != request.Seconds {
			return api.ClipCapture{}, api.ManagementFailure(api.CodeOperationConflict)
		}
		return prior.public, nil
	}
	camera := state.cameras[ref.CameraID]
	source := camera.Sources[ref.StreamID]
	if err := s.checkCaptureCapacity(ctx, camera, ref.StreamID, source, now); err != nil {
		return api.ClipCapture{}, err
	}
	id, err := s.allocateClipID()
	if err != nil {
		return api.ClipCapture{}, err
	}
	admitted, finish, key, err := s.admitCapture(login, ref, camera)
	if err != nil {
		return api.ClipCapture{}, err
	}
	stopCtx, stop := context.WithCancel(context.Background())
	job := &clipJob{op: op, source: source, physical: camera.Camera.PhysicalID, seconds: request.Seconds, stop: stop,
		public: api.ClipCapture{ID: id, CameraID: ref.CameraID, StreamID: ref.StreamID, State: api.ClipRecording,
			StartedAt: now, Deadline: now.Add(time.Duration(request.Seconds) * time.Second)}}
	s.active[source] = true
	s.jobs[id], s.requests[op] = job, job
	s.workers.Go(func() {
		defer finish()
		defer stop()
		s.capture(admitted, stopCtx, job, key)
	})
	return job.public, nil
}

func (s *ClipService) allocateClipID() (string, error) {
	id := randomManagementID()
	if id == "" || s.jobs[id] != nil || slices.ContainsFunc(s.store.index, func(c storedClip) bool { return c.ID == id }) {
		return "", cs.NewError(cs.CodeInternal, nil)
	}
	return id, nil
}

func (s *ClipService) checkCaptureCapacity(ctx context.Context, camera config.CatalogCamera, stream cs.StreamID, source cs.SourceKey, now time.Time) error {
	if !slices.ContainsFunc(camera.Streams, func(profile cs.Stream) bool {
		return profile.ID == stream && profile.Capabilities.Video
	}) {
		return cs.NewError(cs.CodeUnsupported, nil)
	}
	if s.active[source] {
		return cs.NewError(cs.CodeConflict, nil)
	}
	if err := s.store.expire(ctx, now, s.readers); err != nil {
		return err
	}
	if len(s.active) >= maxActiveClips || len(s.jobs) >= maxCaptureJobs ||
		len(s.store.index)+len(s.active) >= maxSavedClips || s.store.bytes+int64(len(s.active)+1)*maxClipBytes > maxClipStore {
		return clipCapacity()
	}
	observed, err := s.viewer.core.StreamSnapshot(ctx, camera.Camera, stream)
	if err != nil || observed.State != cs.StatePlaying || observed.Fault != "" {
		return cs.NewError(cs.CodeStreamUnavailable, nil)
	}
	return nil
}

func (s *ClipService) admitCapture(login string, ref api.StreamRef, camera config.CatalogCamera) (context.Context, func(), config.ControlDeviceKey, error) {
	s.viewer.mu.Lock()
	defer s.viewer.mu.Unlock()
	current := s.viewer.catalogState.Load()
	key := current.deviceKeys[ref.CameraID]
	allowed := func(next *catalogSnapshot) bool {
		item := next.cameras[ref.CameraID]
		return key != "" && next.deviceKeys[ref.CameraID] == key &&
			item.Sources[ref.StreamID] == camera.Sources[ref.StreamID] &&
			item.Camera.PhysicalID == camera.Camera.PhysicalID && s.viewer.clipAllowed(next, login, ref, config.ActionCaptureClips)
	}
	if !allowed(current) || s.viewer.privacyBlocked[key] {
		return nil, nil, "", denied()
	}
	if s.viewer.controlEdits[key] || s.viewer.updating[ref.CameraID] {
		return nil, nil, "", cs.NewError(cs.CodeCameraBusy, nil)
	}
	admitted, finish := s.viewer.trackDeviceWork(s.runtime, key, "", allowed)
	return admitted, finish, key, nil
}

func (s *ClipService) capture(admitted, stopCtx context.Context, job *clipJob, key config.ControlDeviceKey) {
	clip := storedClip{Clip: api.Clip{ID: job.public.ID, CameraID: job.public.CameraID,
		StreamID: job.public.StreamID, Origin: "camstream", StartedAt: job.public.StartedAt,
		ExpiresAt: job.public.StartedAt.Add(clipRetention)}, PhysicalID: job.physical}
	err := s.writeClip(admitted, stopCtx, job, &clip)
	if cs.DescribeError(err).Code == cs.CodeCleanupIncomplete {
		s.viewer.mu.Lock()
		s.viewer.privacyCleanupFailed[key] = true
		s.viewer.mu.Unlock()
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.active, job.source)
	if err == nil {
		err = s.store.publish(admitted, clip)
	}
	if removeErr := s.store.remove(clipPart(clip.ID)); removeErr != nil && err == nil {
		err = removeErr
	}
	job.finished = time.Now()
	if err != nil {
		job.public.State = api.ClipFailed
		job.public.ErrorCode = api.ManagementPublicError(err).Error.Code
		return
	}
	job.public.State, job.public.ClipID = api.ClipSaved, clip.ID
}

func (s *ClipService) writeClip(admitted, stopCtx context.Context, job *clipJob, clip *storedClip) error {
	deadline, cancel := context.WithDeadline(admitted, job.public.Deadline)
	defer cancel()
	recording, stop := context.WithCancel(deadline)
	defer stop()
	delink := context.AfterFunc(stopCtx, stop)
	defer delink()
	file, err := s.store.state.files.openClip(clipPart(clip.ID), true)
	if err != nil {
		return storageFailure()
	}
	defer file.Close() //nolint:errcheck // Successful writes check Sync and Close before publishing.
	writer := clipWriter{file: file}
	err = s.recorder.WriteClip(recording, job.source, time.Duration(job.seconds)*time.Second, &writer)
	if cs.DescribeError(err).Code == cs.CodeCleanupIncomplete {
		return err
	}
	if admitted.Err() != nil {
		return admitted.Err()
	}
	if writer.err != nil {
		return writer.err
	}
	if err != nil && !errors.Is(err, recording.Err()) {
		return err
	}
	if recording.Err() == nil {
		return cs.NewError(cs.CodeStreamUnavailable, nil)
	}
	clip.Bytes, err = clipBoundary(file, writer.bytes)
	if err != nil {
		return err
	}
	if file.Truncate(clip.Bytes) != nil || file.Sync() != nil || file.Close() != nil {
		return storageFailure()
	}
	return nil
}

func (s *ClipService) Capture(ctx context.Context, camera cs.CameraID, id string, stop bool) (api.ClipCapture, error) {
	if !clipIDPattern.MatchString(id) || !config.ValidID(string(camera)) {
		return api.ClipCapture{}, invalid()
	}
	if err := ctx.Err(); err != nil {
		return api.ClipCapture{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	job := s.jobs[id]
	login := principal(ctx)
	if job == nil || job.op.owner != login || job.public.CameraID != camera ||
		!s.viewer.clipAllowed(s.viewer.catalogState.Load(), login, api.StreamRef{CameraID: camera, StreamID: job.public.StreamID}, config.ActionCaptureClips) {
		return api.ClipCapture{}, denied()
	}
	if stop && job.public.State == api.ClipRecording {
		job.public.State = api.ClipStopping
		job.stop()
	}
	return job.public, nil
}

func (s *ClipService) List(ctx context.Context, camera cs.CameraID) (api.ClipList, error) {
	out := api.ClipList{Clips: []api.Clip{}}
	if err := ctx.Err(); err != nil {
		return out, err
	}
	state := s.viewer.catalogState.Load()
	login := principal(ctx)
	item := state.cameras[camera]
	allowed := func(stream cs.StreamID) bool {
		return s.viewer.clipAllowed(state, login, api.StreamRef{CameraID: camera, StreamID: stream}, config.ActionReplayMedia)
	}
	s.viewer.mu.Lock()
	private := s.viewer.privacyBlocked[state.deviceKeys[camera]]
	s.viewer.mu.Unlock()
	if private || !slices.ContainsFunc(item.Streams, func(stream cs.Stream) bool { return allowed(stream.ID) }) {
		return out, denied()
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.store == nil {
		return out, storageFailure()
	}
	for _, clip := range slices.Backward(s.store.index) {
		if clip.CameraID == camera && clip.PhysicalID == item.Camera.PhysicalID &&
			time.Now().Before(clip.ExpiresAt) && allowed(clip.StreamID) {
			out.Clips = append(out.Clips, clip.Clip)
		}
	}
	return out, nil
}

// Play owns the read, its file and the device lease until delivery returns.
func (s *ClipService) Play(ctx context.Context, camera cs.CameraID, id string, deliver func(context.Context, api.Clip, io.ReadSeeker) error) error {
	if !config.ValidID(string(camera)) || !clipIDPattern.MatchString(id) || deliver == nil {
		return invalid()
	}
	clip, err := s.reserveRead(ctx, camera, id)
	if err != nil {
		return err
	}
	ref := api.StreamRef{CameraID: camera, StreamID: clip.StreamID}
	defer func() {
		s.mu.Lock()
		s.openReads--
		if s.readers[id]--; s.readers[id] == 0 {
			delete(s.readers, id)
		}
		s.mu.Unlock()
	}()
	ctx, cancel := context.WithDeadline(ctx, minTime(clip.ExpiresAt, time.Now().Add(clipReadTimeout)))
	defer cancel()
	return s.viewer.runDeviceWork(ctx, ref, config.ActionReplayMedia, func(ctx context.Context) error {
		ctx, revoke := context.WithCancel(ctx)
		defer revoke()
		recheck := func() bool {
			state := s.viewer.catalogState.Load()
			allowed := state.cameras[camera].Camera.PhysicalID == clip.PhysicalID &&
				s.viewer.clipAllowed(state, principal(ctx), ref, config.ActionReplayMedia)
			if !allowed {
				revoke()
			}
			return allowed
		}
		if !recheck() || ctx.Err() != nil {
			return denied()
		}
		file, err := s.openReplay(clip)
		if err != nil {
			return err
		}
		defer file.Close() //nolint:errcheck // Closing a read-only file cannot affect a completed delivery.
		return deliver(ctx, clip.Clip, &replayReader{ctx: ctx, file: file, allowed: recheck})
	})
}

func (s *ClipService) reserveRead(ctx context.Context, camera cs.CameraID, id string) (storedClip, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.store == nil {
		return storedClip{}, storageFailure()
	}
	index := slices.IndexFunc(s.store.index, func(c storedClip) bool { return c.ID == id && c.CameraID == camera })
	if index < 0 || !time.Now().Before(s.store.index[index].ExpiresAt) {
		return storedClip{}, denied()
	}
	clip := s.store.index[index]
	ref := api.StreamRef{CameraID: camera, StreamID: clip.StreamID}
	state := s.viewer.catalogState.Load()
	if !s.viewer.clipAllowed(state, principal(ctx), ref, config.ActionReplayMedia) ||
		state.cameras[camera].Camera.PhysicalID != clip.PhysicalID {
		return storedClip{}, denied()
	}
	if s.openReads >= maxClipReaders {
		return storedClip{}, clipCapacity()
	}
	s.openReads++
	s.readers[id]++
	return clip, nil
}

func (s *ClipService) openReplay(clip storedClip) (*os.File, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.store == nil {
		return nil, storageFailure()
	}
	return s.store.open(clip)
}

type replayReader struct {
	ctx     context.Context
	file    io.ReadSeeker
	allowed func() bool
}

func (r *replayReader) Read(p []byte) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, err
	}
	if !r.allowed() {
		return 0, denied()
	}
	return r.file.Read(p[:min(len(p), 32<<10)])
}
func (r *replayReader) Seek(offset int64, whence int) (int64, error) {
	return r.file.Seek(offset, whence)
}

func minTime(a, b time.Time) time.Time {
	if a.Before(b) {
		return a
	}
	return b
}
