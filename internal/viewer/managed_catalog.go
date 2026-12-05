package viewer

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/netip"
	"slices"
	"time"

	"github.com/goliatone/go-cam-stream/config"
	"github.com/goliatone/go-cam-stream/data/api"
	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
	"github.com/goliatone/go-cam-stream/pkg/camstream/strategies/rtsp"
	secrets "github.com/goliatone/go-secrets"
)

// ManagedRecord is private durable metadata. The creation anchor is permanent;
// bounded receipts can expire without permitting a second camera creation.
type ManagedRecord struct {
	ID                 cs.CameraID               `json:"id"`
	PhysicalID         cs.PhysicalCameraID       `json:"physical_id"`
	Name               string                    `json:"name"`
	Source             api.CameraSourceKind      `json:"source,omitempty"`
	Creator            string                    `json:"creator"`
	Binding            AddressBinding            `json:"binding"`
	Path               string                    `json:"path"`
	Query              string                    `json:"query"`
	CredentialID       string                    `json:"credential_id,omitempty"`
	ConnectionRevision string                    `json:"connection_revision,omitempty"`
	CreationKey        string                    `json:"creation_key"`
	CreatedAt          time.Time                 `json:"created_at"`
	Association        *config.DeviceAssociation `json:"device_association,omitempty"`
	Movement           *ManagedMovement          `json:"movement,omitempty"`
	Actions            config.ActionGrants       `json:"actions,omitempty"`
	Viewpoints         *managedViewpoints        `json:"viewpoints,omitempty"`
	Patrol             *managedPatrol            `json:"patrol,omitempty"`
	Privacy            *ManagedPrivacy           `json:"privacy,omitempty"`
}

func (r ManagedRecord) displayEndpoint() string {
	return (playbackAddress{Host: r.Binding.Host, Port: r.Binding.Port, Path: r.Path, Query: r.Query}).display()
}

func (r ManagedRecord) requiresV2() bool {
	return r.Association != nil || r.Movement != nil || r.Privacy != nil || r.Viewpoints != nil || r.Patrol != nil || len(r.Actions) != 0
}

type ManagedPrivacy struct {
	Phase        config.PrivacyPhase `json:"phase"`
	Revision     string              `json:"revision"`
	OperationKey string              `json:"operation_key,omitempty"`
	Actor        string              `json:"actor,omitempty"`
}

type ManagedMovement struct {
	Driver       string         `json:"driver"`
	Endpoint     netip.AddrPort `json:"endpoint"`
	CredentialID string         `json:"credential_id,omitempty"` // empty uses the saved playback sign-in
	InvertPan    bool           `json:"invert_pan,omitempty"`
	Revision     string         `json:"revision"`
	NeedsCheck   bool           `json:"needs_check,omitempty"`
	Firmware     string         `json:"firmware,omitempty"`
	Target       string         `json:"target,omitempty"`
	CheckedAt    *time.Time     `json:"checked_at,omitempty"`
}

func (ManagedRecord) String() string   { return "[managed camera]" }
func (ManagedRecord) GoString() string { return "[managed camera]" }

type ManagedCredential struct {
	ID       string `json:"id"`
	Username []byte `json:"username"`
	Password []byte `json:"password"`
}

func (ManagedCredential) String() string   { return "[managed credential]" }
func (ManagedCredential) GoString() string { return "[managed credential]" }

type ManagedReceipt struct {
	OperationKey    string            `json:"operation_key"`
	Owner           string            `json:"owner"`
	CandidateID     cs.CameraID       `json:"candidate_id"`
	Kind            api.OperationKind `json:"kind,omitempty"` // empty for a save or sign-in change
	Fingerprint     string            `json:"fingerprint"`    // save contains only IDs/revisions, never a credential hash
	ExpiresAt       time.Time         `json:"expires_at"`
	StoppedSessions int               `json:"stopped_sessions,omitempty"`
}

// isSave reports whether a receipt records a draft save rather than a change
// made directly to a saved camera.
func (r ManagedReceipt) isSave() bool { return r.Kind == "" }

// ManagedTombstone keeps a removed camera's creation anchor while a receipt
// still names it, so neither its creation nor its removal can be replayed into
// a second camera. Tombstones leave with their last receipt.
type ManagedTombstone struct {
	ID          cs.CameraID `json:"id"`
	Creator     string      `json:"creator"`
	CreationKey string      `json:"creation_key"`
	RemovedAt   time.Time   `json:"removed_at"`
}

type ManagedCatalog struct {
	Schema         int                 `json:"schema,omitempty"`
	Cameras        []ManagedRecord     `json:"cameras"`
	Credentials    []ManagedCredential `json:"credentials"`
	Receipts       []ManagedReceipt    `json:"receipts"`
	RemovedStartup []cs.CameraID       `json:"removed_startup,omitempty"`
	Removed        []ManagedTombstone  `json:"removed,omitempty"`
}

func (ManagedCatalog) String() string   { return "[managed catalog redacted]" }
func (ManagedCatalog) GoString() string { return "[managed catalog redacted]" }
func DecodeManagedCatalog(state ManagedState) (ManagedCatalog, error) {
	out := ManagedCatalog{Cameras: []ManagedRecord{}, Credentials: []ManagedCredential{}, Receipts: []ManagedReceipt{}}
	if state.Revision == 0 && len(state.Payload) == 0 {
		return out, nil
	}
	if !uniqueJSON(state.Payload) {
		return ManagedCatalog{}, storageFailure()
	}
	var header struct {
		Schema json.RawMessage `json:"schema"`
	}
	if json.Unmarshal(state.Payload, &header) != nil || (len(header.Schema) != 0 && string(header.Schema) != "2") {
		return ManagedCatalog{}, storageFailure()
	}
	d := json.NewDecoder(bytes.NewReader(state.Payload))
	d.DisallowUnknownFields()
	if d.Decode(&out) != nil || d.Decode(new(any)) != io.EOF {
		return ManagedCatalog{}, storageFailure()
	}
	if err := out.Validate(); err != nil {
		out.Destroy()
		return ManagedCatalog{}, err
	}
	return out, nil
}
func (m ManagedCatalog) Validate() error {
	if (m.Schema != 0 && m.Schema != 2) || m.Cameras == nil || m.Credentials == nil || m.Receipts == nil || len(m.Cameras) > 65535 ||
		len(m.Credentials) > len(m.Cameras)*2 || len(m.Receipts) > api.MaxSaveReceipts || len(m.Removed) > api.MaxSaveReceipts || len(m.RemovedStartup) > 65535 ||
		(m.Schema == 0 && len(m.RemovedStartup) != 0) {
		return storageFailure()
	}
	ids := map[cs.CameraID]bool{}
	physical := map[cs.PhysicalCameraID]bool{}
	anchors := map[string]bool{}
	credentials := map[string]bool{}
	used := map[string]bool{}
	patrols := map[config.ControlDeviceKey]bool{}
	for _, c := range m.Credentials {
		if !config.ValidID(c.ID) || credentials[c.ID] || !validManagedCredential(c) {
			return storageFailure()
		}
		credentials[c.ID] = true
	}
	for i, c := range m.Cameras {
		if c.Source != "" && c.Source != api.CameraSourceTapoC260 && c.Source != api.CameraSourceCamstreamMac {
			return storageFailure()
		}
		key := c.Creator + "\x00" + c.CreationKey
		if !config.ValidID(string(c.ID)) || !config.ValidID(string(c.PhysicalID)) || !config.ValidLogin(c.Creator) || ids[c.ID] || physical[c.PhysicalID] || anchors[key] || c.Name == "" || len(c.Name) > rtsp.MaxLabelBytes || c.CreatedAt.IsZero() || (api.Mutation{OperationKey: c.CreationKey, RuntimeEpoch: "stored"}).Validate() != nil {
			return storageFailure()
		}
		ids[c.ID] = true
		physical[c.PhysicalID] = true
		anchors[key] = true
		if m.Schema == 0 && (c.requiresV2() || c.Source != "") {
			return storageFailure()
		}
		if c.ConnectionRevision != "" && !config.ValidID(c.ConnectionRevision) {
			return storageFailure()
		}
		if c.CredentialID != "" {
			if !credentials[c.CredentialID] || used[c.CredentialID] {
				return storageFailure()
			}
			used[c.CredentialID] = true
		}
		if c.Movement != nil && c.Movement.CredentialID != "" {
			id := c.Movement.CredentialID
			if !credentials[id] || used[id] {
				return storageFailure()
			}
			used[id] = true
		}
		if err := c.validateControls(); err != nil {
			return err
		}
		if c.Patrol != nil && c.Patrol.Schedule.Enabled {
			if patrols[c.Patrol.Key] {
				return storageFailure()
			}
			patrols[c.Patrol.Key] = true
		}
		if validateBinding(c.Binding) != nil {
			return storageFailure()
		}
		for _, old := range m.Cameras[:i] {
			if BindingOverlap(old.Binding, c.Binding) {
				return duplicateCamera()
			}
		}
		if _, err := compileManaged(context.Background(), c); err != nil {
			return storageFailure()
		}
	}
	if len(used) != len(credentials) {
		return storageFailure()
	}
	removed := map[cs.CameraID]string{} // tombstone ID -> creator
	for _, t := range m.Removed {
		key := t.Creator + "\x00" + t.CreationKey
		if !config.ValidID(string(t.ID)) || !config.ValidLogin(t.Creator) || ids[t.ID] || removed[t.ID] != "" || anchors[key] || t.RemovedAt.IsZero() || (api.Mutation{OperationKey: t.CreationKey, RuntimeEpoch: "stored"}).Validate() != nil {
			return storageFailure()
		}
		removed[t.ID] = t.Creator
		anchors[key] = true
	}
	startupRemoved := map[cs.CameraID]bool{}
	for _, id := range m.RemovedStartup {
		if !config.ValidID(string(id)) || ids[id] || removed[id] != "" || startupRemoved[id] {
			return storageFailure()
		}
		startupRemoved[id] = true
	}
	receipts := map[string]bool{}
	for _, r := range m.Receipts {
		key := r.Owner + "\x00" + r.OperationKey
		if receipts[key] || (api.Mutation{OperationKey: r.OperationKey, RuntimeEpoch: "stored"}).Validate() != nil || r.Fingerprint == "" || r.ExpiresAt.IsZero() {
			return storageFailure()
		}
		receipts[key] = true
		if r.StoppedSessions < 0 || (r.Kind != api.OperationRemove && r.StoppedSessions != 0) {
			return storageFailure()
		}
		// A removal receipt names its tombstone. A change receipt never reuses a
		// creation key; a save receipt may only reuse its own camera's.
		if r.Kind == api.OperationRemove {
			if (removed[r.CandidateID] != r.Owner && !startupRemoved[r.CandidateID]) || anchors[key] {
				return storageFailure()
			}
			continue
		}
		if !ids[r.CandidateID] || (!r.isSave() && ((r.Kind != api.OperationRename && r.Kind != api.OperationMovementSave) || anchors[key])) {
			return storageFailure()
		}
		matched := false
		for _, c := range m.Cameras {
			if c.ID == r.CandidateID && c.Creator == r.Owner && (!anchors[key] || c.CreationKey == r.OperationKey) {
				matched = true
			}
		}
		if !matched {
			return storageFailure()
		}
	}
	return nil
}
func (m *ManagedCatalog) Destroy() {
	for i := range m.Credentials {
		clear(m.Credentials[i].Username)
		clear(m.Credentials[i].Password)
	}
	m.Credentials = nil
}
func (r ManagedRecord) validateControls() error {
	if r.Association != nil && (!r.Association.Bound() || !config.ValidID(string(r.Association.Key)) || !config.ValidID(r.Association.Revision)) {
		return storageFailure()
	}
	if r.Movement != nil {
		m := r.Movement
		addr := m.Endpoint.Addr()
		if (!m.NeedsCheck && r.Association == nil) || m.Driver != config.MovementONVIF || !addr.IsPrivate() || addr.Zone() != "" ||
			m.Endpoint.Port() == 0 || !config.ValidID(m.Revision) || (m.Target != "" && !config.ValidID(m.Target)) {
			return storageFailure()
		}
		if !m.NeedsCheck && m.CredentialID == "" && (r.CredentialID == "" || addr.String() != r.Binding.Selected) {
			return storageFailure()
		}
	}
	if p := r.Privacy; p != nil {
		if r.Association == nil || !p.Phase.Valid() || !config.ValidID(p.Revision) ||
			(p.Phase == config.PrivacyPending && (p.Actor != r.Creator || (api.Mutation{OperationKey: p.OperationKey, RuntimeEpoch: "stored"}).Validate() != nil)) {
			return storageFailure()
		}
	}
	if r.Viewpoints != nil && !r.Viewpoints.valid() {
		return storageFailure()
	}
	if r.Patrol != nil && !r.Patrol.valid(r.Creator) {
		return storageFailure()
	}
	for action, logins := range r.Actions {
		switch action {
		case config.ActionMove, config.ActionTalk, config.ActionReadAlerts, config.ActionCaptureClips, config.ActionReplayMedia:
		default:
			return storageFailure()
		}
		if len(logins) != 1 || logins[0] != r.Creator {
			return storageFailure()
		}
	}
	return nil
}

func credentialRefs(id string) (username, password secrets.Reference) {
	if id != "" {
		username, _ = secrets.ParseReference("managed://" + id + "/username")
		password, _ = secrets.ParseReference("managed://" + id + "/password")
	}
	return username, password
}

func compileRTSP(r ManagedRecord) (cs.CameraConfig, error) {
	username, password := credentialRefs(r.CredentialID)
	return (rtsp.Config{Host: r.Binding.Selected, Port: r.Binding.Port, UsernameRef: username, PasswordRef: password,
		Profiles: []rtsp.Profile{{ID: "default", Name: "Default", Path: r.Path, Query: r.Query}}}).Normalize()
}

func compileManaged(ctx context.Context, r ManagedRecord) (config.CatalogCamera, error) {
	normalized, err := compileRTSP(r)
	if err != nil {
		return config.CatalogCamera{}, err
	}
	camera := cs.Camera{ID: r.ID, Name: r.Name, PhysicalID: r.PhysicalID, Config: normalized}
	strategy := rtsp.Strategy{}
	streams, err := strategy.Streams(ctx, camera)
	if err != nil {
		return config.CatalogCamera{}, err
	}
	spec, err := strategy.Resolve(ctx, camera, "default")
	if err != nil {
		return config.CatalogCamera{}, err
	}
	item := config.CatalogCamera{
		Camera: camera, Streams: streams, Sources: map[cs.StreamID]cs.SourceKey{"default": spec.Key},
		ManagedOwner: r.Creator, Playback: config.ProjectPlayback(normalized), Actions: r.Actions.Clone(),
	}
	// Older address edits could leave an association for the prior IP in a
	// stale movement record. Do not project that association at startup.
	stalePin := r.Privacy == nil && r.Movement != nil && r.Movement.NeedsCheck && r.Movement.Endpoint.Addr().String() != r.Binding.Selected
	if r.Association != nil && !stalePin {
		item.Association = *r.Association
	}
	if r.Privacy != nil {
		item.Privacy = r.Privacy.Phase
	}
	if r.Movement != nil && !r.Movement.NeedsCheck {
		if r.Association == nil {
			return config.CatalogCamera{}, storageFailure()
		}
		m := r.Movement
		id := m.CredentialID
		if id == "" {
			id = r.CredentialID
		}
		username, password := credentialRefs(id)
		item.Movement = &config.MovementBinding{Driver: m.Driver, InvertPan: m.InvertPan, Revision: m.Revision,
			Device:     config.MovementDevice{Identity: config.ControlDeviceKey(r.Association.Identity), Firmware: m.Firmware, Target: m.Target},
			Connection: config.MovementConnection{Endpoint: m.Endpoint, UsernameRef: username, PasswordRef: password}}
	}
	return item, nil
}

// startupCatalog applies dashboard removals to YAML cameras and their grants.
func (m ManagedCatalog) startupCatalog(base config.Catalog) config.Catalog {
	if len(m.RemovedStartup) == 0 {
		return base
	}
	removed := make(map[cs.CameraID]bool, len(m.RemovedStartup))
	for _, id := range m.RemovedStartup {
		removed[id] = true
	}
	out := config.Catalog{Cameras: make([]config.CatalogCamera, 0, len(base.Cameras)), Access: make([]config.Access, 0, len(base.Access))}
	for _, camera := range base.Cameras {
		if !removed[camera.Camera.ID] {
			out.Cameras = append(out.Cameras, camera)
		}
	}
	for _, access := range base.Access {
		grants := slices.DeleteFunc(slices.Clone(access.Grants), func(grant config.Grant) bool {
			return removed[grant.CameraID]
		})
		out.Access = append(out.Access, config.Access{Login: access.Login, Grants: grants})
	}
	return out
}

// MergeManagedCatalog performs no DNS or media I/O. baseBindings contains fresh
// host-owned identity observations; unresolved base hosts block admission in T02.
func MergeManagedCatalog(ctx context.Context, base config.Catalog, overlay ManagedCatalog, baseBindings []AddressBinding, maxSources int) (config.Catalog, error) {
	if overlay.Validate() != nil {
		return config.Catalog{}, storageFailure()
	}
	base = overlay.startupCatalog(base)
	out := config.Catalog{Cameras: slices.Clone(base.Cameras), Access: make([]config.Access, len(base.Access))}
	for i, a := range base.Access {
		out.Access[i] = config.Access{Login: a.Login, Grants: slices.Clone(a.Grants)}
		for j := range out.Access[i].Grants {
			out.Access[i].Grants[j].Streams = slices.Clone(a.Grants[j].Streams)
		}
	}
	sources := map[cs.SourceKey]bool{}
	for _, c := range base.Cameras {
		for _, key := range c.Sources {
			sources[key] = true
		}
	}
	for _, r := range overlay.Cameras {
		for _, c := range base.Cameras {
			if c.Camera.ID == r.ID || c.Camera.PhysicalID == r.PhysicalID {
				return config.Catalog{}, duplicateCamera()
			}
		}
		for _, b := range baseBindings {
			if BindingOverlap(b, r.Binding) {
				return config.Catalog{}, duplicateCamera()
			}
		}
		// Literal base addresses and logical host equality require no resolver.
		for _, c := range base.Cameras {
			endpoint := c.PlaybackAddress()
			host, port := endpoint.Host, endpoint.Port
			if port == r.Binding.Port && host == r.Binding.Host {
				return config.Catalog{}, duplicateCamera()
			}
			if ip, err := netip.ParseAddr(host); err == nil {
				binding := AddressBinding{Host: host, Port: port, Selected: ip.Unmap().String(), Addresses: []string{ip.Unmap().String()}}
				if BindingOverlap(binding, r.Binding) {
					return config.Catalog{}, duplicateCamera()
				}
			}
		}
		item, err := compileManaged(ctx, r)
		if err != nil {
			return config.Catalog{}, err
		}
		for _, key := range item.Sources {
			if sources[key] {
				return config.Catalog{}, duplicateCamera()
			}
			sources[key] = true
		}
		out.Cameras = append(out.Cameras, item)
		grant := config.Grant{CameraID: r.ID, Streams: []cs.StreamID{"default"}, View: true, Diagnose: true, Reconnect: true}
		index := -1
		for i, a := range out.Access {
			if a.Login == r.Creator {
				index = i
				break
			}
		}
		if index < 0 {
			out.Access = append(out.Access, config.Access{Login: r.Creator, Grants: []config.Grant{grant}})
		} else {
			out.Access[index].Grants = append(out.Access[index].Grants, grant)
		}
	}
	if maxSources < 1 || len(sources) > maxSources {
		return config.Catalog{}, cs.NewError(cs.CodeCapacityExceeded, nil)
	}
	return out, nil
}
