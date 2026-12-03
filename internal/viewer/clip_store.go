package viewer

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"regexp"
	"slices"
	"time"

	"github.com/goliatone/go-cam-stream/config"
	"github.com/goliatone/go-cam-stream/data/api"
	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
)

const (
	clipRetention = 7 * 24 * time.Hour
	maxClipBytes  = 64 << 20
	maxClipStore  = 512 << 20
	maxSavedClips = 256
)

var clipIDPattern = regexp.MustCompile(`^[0-9a-f]{32}$`)

func clipFile(id string) string { return "clip-" + id + ".mp4" }
func clipPart(id string) string { return "clip-" + id + ".part" }

type storedClip struct {
	api.Clip
	PhysicalID cs.PhysicalCameraID `json:"physical_id"`
}

type clipStore struct {
	state   *PrivateStateStore
	index   []storedClip
	bytes   int64
	version uint64
	bad     bool
}

// On disk, media becomes authoritative only once included in the installation's
// durable index. Startup removes owned temporary and unreferenced media files.
func openClipStore(ctx context.Context, dir, installation string) (*clipStore, error) {
	state, err := OpenPrivateState(ctx, dir, installation)
	if err != nil {
		return nil, err
	}
	s := &clipStore{state: state}
	if err = s.load(ctx); err != nil {
		return nil, errors.Join(err, state.Close())
	}
	return s, nil
}

func (s *clipStore) load(ctx context.Context) error {
	state, err := s.state.Load(ctx)
	if err != nil {
		return err
	}
	if state.Revision > 0 {
		if json.Unmarshal(state.Payload, &s.index) != nil || s.index == nil || len(s.index) > maxSavedClips {
			return storageFailure()
		}
	}
	s.version = state.Revision
	keep, err := s.checkIndex()
	if err != nil {
		return err
	}
	names, err := s.state.files.clipNames()
	if err != nil {
		return storageFailure()
	}
	for _, name := range names {
		if !keep[name] {
			if err = s.remove(name); err != nil {
				return err
			}
		}
	}
	return s.state.files.syncDir()
}

func (s *clipStore) checkIndex() (map[string]bool, error) {
	keep := map[string]bool{}
	for _, clip := range s.index {
		if !validStoredClip(clip) || keep[clipFile(clip.ID)] {
			return nil, storageFailure()
		}
		keep[clipFile(clip.ID)] = true
		file, err := s.open(clip)
		if err != nil {
			return nil, err
		}
		if err = file.Close(); err != nil {
			return nil, storageFailure()
		}
		s.bytes += clip.Bytes
	}
	if s.bytes > maxClipStore {
		return nil, storageFailure()
	}
	return keep, nil
}

func validStoredClip(clip storedClip) bool {
	return clipIDPattern.MatchString(clip.ID) && clip.Origin == "camstream" && config.ValidID(string(clip.PhysicalID)) &&
		config.ValidID(string(clip.CameraID)) && config.ValidID(string(clip.StreamID)) &&
		!clip.StartedAt.IsZero() && clip.ExpiresAt.Equal(clip.StartedAt.Add(clipRetention)) &&
		clip.Bytes > 0 && clip.Bytes <= maxClipBytes
}

func (s *clipStore) open(clip storedClip) (*os.File, error) {
	file, err := s.state.files.openClip(clipFile(clip.ID), false)
	if err != nil {
		return nil, storageFailure()
	}
	info, err := file.Stat()
	if err != nil || info.Size() != clip.Bytes {
		return nil, errors.Join(storageFailure(), file.Close())
	}
	return file, nil
}

func (s *clipStore) remove(name string) error {
	if err := s.state.files.remove(name); err != nil && !errors.Is(err, os.ErrNotExist) {
		s.bad = true
		return storageFailure()
	}
	return nil
}

func (s *clipStore) commit(ctx context.Context, next []storedClip) error {
	id := randomManagementID()
	if id == "" || s.bad {
		return storageFailure()
	}
	body, err := json.Marshal(next)
	if err != nil {
		return storageFailure()
	}
	state := ManagedState{Revision: s.version + 1, CommitID: id, Payload: body}
	outcome, err := s.state.Commit(ctx, s.version, state)
	if outcome == CommitUnknown {
		// Keep the media if recovery cannot identify the authoritative index.
		// Only a durable index is exposed while the process remains alive.
		recovery, _, recoveryErr := s.state.Recover(context.WithoutCancel(ctx))
		if recoveryErr != nil {
			s.bad = true
			return storageFailure()
		}
		if recovery.CommitID != id {
			return storageFailure()
		}
		err = nil
	}
	if err != nil {
		return err
	}
	s.version = state.Revision
	s.index = next
	return nil
}

func (s *clipStore) publish(ctx context.Context, clip storedClip) error {
	file, err := s.state.files.openClip(clipFile(clip.ID), true)
	if err != nil {
		return storageFailure()
	}
	// Verify the destination is ours and reserve its name against overwrite.
	if err = file.Close(); err == nil {
		err = s.state.files.renameClip(clipPart(clip.ID), clipFile(clip.ID))
	}
	if err == nil {
		err = s.state.files.syncDir()
	}
	if err == nil {
		err = s.commit(ctx, append(slices.Clone(s.index), clip))
	}
	if err != nil {
		if !s.bad {
			return errors.Join(storageFailure(), s.remove(clipFile(clip.ID)))
		}
		return storageFailure()
	}
	s.bytes += clip.Bytes
	return nil
}

func (s *clipStore) expire(ctx context.Context, now time.Time, readers map[string]int) error {
	if s.bad {
		return storageFailure()
	}
	keep := make([]storedClip, 0, len(s.index))
	var removed []storedClip
	for _, clip := range s.index {
		if !now.Before(clip.ExpiresAt) && readers[clip.ID] == 0 {
			removed = append(removed, clip)
		} else {
			keep = append(keep, clip)
		}
	}
	if len(removed) == 0 {
		return nil
	}
	if err := s.commit(ctx, keep); err != nil {
		return err
	}
	for _, clip := range removed {
		if err := s.remove(clipFile(clip.ID)); err != nil {
			return err
		}
		s.bytes -= clip.Bytes
	}
	if err := s.state.files.syncDir(); err != nil {
		s.bad = true
		return storageFailure()
	}
	return nil
}

type clipWriter struct {
	file  io.Writer
	bytes int64
	err   error
}

func (w *clipWriter) Write(p []byte) (int, error) {
	if int64(len(p)) > maxClipBytes-w.bytes {
		w.err = clipCapacity()
		return 0, w.err
	}
	n, err := w.file.Write(p)
	w.bytes += int64(n)
	if err != nil {
		w.err = storageFailure()
	}
	return n, w.err
}
