package viewer

import (
	"context"
	"reflect"
	"slices"

	"github.com/goliatone/go-cam-stream/config"
	"github.com/goliatone/go-cam-stream/data/api"
	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
	"github.com/goliatone/go-cam-stream/pkg/camstream/strategies/ec70"
	"github.com/goliatone/go-cam-stream/pkg/camstream/strategies/rtsp"
)

type catalogSnapshot struct {
	cameras           map[cs.CameraID]config.CatalogCamera
	order             []cs.CameraID
	aliases           map[cs.SourceKey][]api.StreamRef
	access            map[string]map[scope]rights
	managers          map[string]bool
	revision          api.CatalogRevision
	deviceKeys        map[cs.CameraID]config.ControlDeviceKey
	ambiguousControls map[cs.CameraID]bool
}
type catalogContextKey struct{ service *CameraService }

func newCatalogSnapshot(catalog config.Catalog, revision api.CatalogRevision, managers []string) (*catalogSnapshot, error) {
	state := &catalogSnapshot{cameras: map[cs.CameraID]config.CatalogCamera{}, aliases: map[cs.SourceKey][]api.StreamRef{}, access: map[string]map[scope]rights{}, managers: map[string]bool{}, revision: revision}
	if err := state.loadCatalog(catalog); err != nil {
		return nil, err
	}
	state.resolveControlDevices()
	for _, login := range managers {
		if !config.ValidLogin(login) {
			return nil, invalid()
		}
		state.managers[login] = true
	}
	return state, nil
}
func (s *CameraService) captureCatalog(ctx context.Context) context.Context {
	return context.WithValue(ctx, catalogContextKey{s}, s.catalogState.Load())
}
func (s *CameraService) snapshot(ctx context.Context) *catalogSnapshot {
	if v, ok := ctx.Value(catalogContextKey{s}).(*catalogSnapshot); ok {
		return v
	}
	return s.catalogState.Load()
}
func (s *CameraService) CatalogRevision() api.CatalogRevision { return s.catalogState.Load().revision }
func (s *CameraService) AdmittedPrincipals() map[string]bool {
	snapshot := s.catalogState.Load()
	out := map[string]bool{}
	for login := range snapshot.access {
		out[login] = true
	}
	for login := range snapshot.managers {
		out[login] = true
	}
	return out
}

// PublishCatalog atomically replaces a prevalidated immutable generation. Caller
// owns the management mutation gate and has already established durability.
// beforePublish installs only additive secret bindings before new camera IDs can
// be admitted. Existing source/config/grant definitions cannot change here.
func (s *CameraService) PublishCatalog(catalog config.Catalog, revision api.CatalogRevision, managers []string, beforePublish func() error) error {
	return s.publishCatalog(catalog, revision, managers, catalogChange{}, beforePublish)
}

// catalogChange names the one managed camera a publication may alter, and how.
// Everything else stays add-only: other cameras, grants and order are unchanged.
type catalogChange struct {
	camera      cs.CameraID
	credentials bool // credential references and sources may change
	address     bool // host, port, path and query may change too
	movement    bool // the binding, association and owner movement grant may change
	rename      bool // the display name may change
	remove      bool // the camera and its grants leave the catalog
}

// checkCatalog applies publication's rules to a prepared generation without
// publishing it, so a change that publication would refuse is never committed.
func (s *CameraService) checkCatalog(catalog config.Catalog, revision api.CatalogRevision, managers []string, change catalogChange) error {
	next, err := newCatalogSnapshot(catalog, revision, managers)
	if err != nil {
		return err
	}
	s.publication.Lock()
	defer s.publication.Unlock()
	return validateCatalogChange(s.catalogState.Load(), next, change)
}

func (s *CameraService) publishCatalog(catalog config.Catalog, revision api.CatalogRevision, managers []string, change catalogChange, beforePublish func() error) error {
	next, err := newCatalogSnapshot(catalog, revision, managers)
	if err != nil {
		return err
	}
	s.publication.Lock()
	defer s.publication.Unlock()
	if err = validateCatalogChange(s.catalogState.Load(), next, change); err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if beforePublish != nil {
		if err = beforePublish(); err != nil {
			return err
		}
	}
	// A persisted observation gives recovery context. Even a previously off
	// device needs a fresh readback before admitting work after startup.
	if old := s.catalogState.Load(); old.revision.RuntimeEpoch == "" {
		s.restorePrivacyFence(next)
	}
	for id, revision := range s.staleMovement {
		if movement := next.cameras[id].Movement; movement == nil || movement.Revision != revision {
			delete(s.staleMovement, id)
		}
	}
	for work := range s.activeWork {
		if !work.allowed(next) {
			work.cancel()
		}
	}
	s.catalogState.Store(next)
	return nil
}

// validateCatalogChange is called under the publication lock.
func validateCatalogChange(old, next *catalogSnapshot, change catalogChange) error {
	revision := next.revision
	if revision.RuntimeEpoch == "" || revision.Generation == 0 {
		return invalid()
	}
	if old.revision.RuntimeEpoch != "" && (revision.RuntimeEpoch != old.revision.RuntimeEpoch || revision.Generation != old.revision.Generation+1) {
		return api.ManagementFailure(api.CodeCatalogConflict)
	}
	// Publication preserves existing aliases, grants and selection order; only a
	// removal takes its camera out, and nothing is added alongside it.
	order := old.order
	if change.remove {
		order = slices.DeleteFunc(slices.Clone(old.order), func(id cs.CameraID) bool { return id == change.camera })
		if len(order) == len(old.order) || !slices.Equal(next.order, order) {
			return invalid()
		}
	}
	if len(next.order) < len(order) || !slices.Equal(next.order[:len(order)], order) {
		return invalid()
	}
	for id, camera := range old.cameras {
		candidate, ok := next.cameras[id]
		if change.remove && id == change.camera {
			if ok || camera.ManagedOwner == "" {
				return invalid()
			}
			continue
		}
		if !ok {
			return invalid()
		}
		if id == change.camera {
			if camera.ManagedOwner == "" {
				return invalid()
			}
			if change.credentials || change.address {
				camera.Camera.Config = replacePlaybackConfig(camera.Camera.Config, candidate.Camera.Config, change.address)
				if camera.Camera.Config == nil {
					return invalid()
				}
				camera.Sources = candidate.Sources
				if camera.Movement != nil && candidate.Movement == nil {
					camera.Movement = nil // this edit invalidated its verification
				}
			}
			if change.address {
				if (camera.Playback.Host != candidate.Playback.Host || camera.Playback.Port != candidate.Playback.Port) &&
					camera.Privacy == "" && candidate.Association == (config.DeviceAssociation{}) {
					camera.Association = config.DeviceAssociation{}
				}
				camera.Playback = candidate.Playback
			}
			if change.movement {
				if next.ambiguousControls[id] {
					return cs.NewError(cs.CodeConflict, nil)
				}
				camera.Association, camera.Movement = candidate.Association, candidate.Movement
				camera.Actions = camera.Actions.Clone()
				if camera.Actions == nil && candidate.Actions != nil {
					camera.Actions = make(config.ActionGrants)
				}
				delete(camera.Actions, config.ActionMove)
				if grants := candidate.Actions[config.ActionMove]; len(grants) != 0 {
					camera.Actions[config.ActionMove] = grants
				}
				if len(camera.Actions) == 0 && candidate.Actions == nil {
					camera.Actions = nil
				}
			}
			if change.rename {
				camera.Camera.Name = candidate.Camera.Name
			}
		}
		if !reflect.DeepEqual(candidate, camera) {
			return invalid()
		}
	}
	for login, grants := range old.access {
		for key, value := range grants {
			if change.remove && key.camera == change.camera {
				if _, kept := next.access[login][key]; kept {
					return invalid()
				}
				continue
			}
			if next.access[login][key] != value {
				return invalid()
			}
		}
	}
	return nil
}

func replacePlaybackConfig(current, candidate cs.CameraConfig, address bool) cs.CameraConfig {
	switch old := current.(type) {
	case rtsp.Config:
		next, ok := candidate.(rtsp.Config)
		if !ok {
			return nil
		}
		old.UsernameRef, old.PasswordRef = next.UsernameRef, next.PasswordRef
		if address {
			old.Host, old.Port, old.Profiles = next.Host, next.Port, next.Profiles
		}
		return old
	case ec70.Config:
		next, ok := candidate.(ec70.Config)
		if !ok {
			return nil
		}
		old.UsernameRef, old.PasswordRef = next.UsernameRef, next.PasswordRef
		if address {
			old.Host, old.Port = next.Host, next.Port
		}
		return old
	default:
		return nil
	}
}

// resolveControlDevices groups verified aliases and marks ambiguous routes
// unavailable for control. Playback identity and camera grants remain separate.
func (s *catalogSnapshot) resolveControlDevices() {
	s.deviceKeys = make(map[cs.CameraID]config.ControlDeviceKey, len(s.cameras))
	s.ambiguousControls = make(map[cs.CameraID]bool)
	byPhysical := make(map[cs.PhysicalCameraID]config.ControlDeviceKey)
	disputed := make(map[config.ControlDeviceKey]bool)
	for _, id := range s.order {
		item := s.cameras[id]
		if !item.Association.Bound() {
			continue
		}
		physical, key := item.Camera.PhysicalID, item.Association.Key
		if previous := byPhysical[physical]; previous != "" && previous != key {
			disputed[previous], disputed[key] = true, true
		} else {
			byPhysical[physical] = key
		}
	}
	for _, id := range s.order {
		item := s.cameras[id]
		if key := byPhysical[item.Camera.PhysicalID]; key != "" {
			s.deviceKeys[id] = key
		} else {
			s.deviceKeys[id] = item.Association.ControlKey(item.Camera.PhysicalID)
		}
	}
	for i, id := range s.order {
		item := s.cameras[id]
		if item.Movement == nil {
			continue
		}
		for _, otherID := range s.order[i+1:] {
			other := s.cameras[otherID]
			if other.Movement != nil && controlConflict(item, other, s.deviceKeys[id] == s.deviceKeys[otherID]) {
				disputed[s.deviceKeys[id]], disputed[s.deviceKeys[otherID]] = true, true
			}
		}
	}
	for id, key := range s.deviceKeys {
		if disputed[key] {
			s.ambiguousControls[id] = true
		}
	}
}

func controlConflict(a, b config.CatalogCamera, sameKey bool) bool {
	aID, bID := a.Association.Identity, b.Association.Identity
	hasIdentities := a.Association.Bound() && b.Association.Bound() && aID != "" && bID != ""
	if sameKey {
		return hasIdentities && aID != bID
	}
	if a.Camera.PhysicalID == b.Camera.PhysicalID || (hasIdentities && aID == bID) {
		return true
	}
	aPin, bPin := a.Movement.Connection.Endpoint.Addr(), b.Movement.Connection.Endpoint.Addr()
	if aPin.Unmap() != bPin.Unmap() || hasIdentities {
		return false
	}
	return !(a.Association.Bound() && b.Association.Bound() && a.Association.Distinct && b.Association.Distinct)
}
