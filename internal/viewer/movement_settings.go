package viewer

import (
	"context"
	"net/netip"
	"slices"
	"time"

	"github.com/goliatone/go-cam-stream/config"
	"github.com/goliatone/go-cam-stream/data/api"
	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
)

type movementVerifier interface {
	CameraMover
	VerifyMovement(context.Context, config.MovementConnection) (config.MovementDevice, error)
	NudgeVerified(context.Context, config.MovementConnection, api.MoveDirection, config.MovementDevice) (config.MovementDevice, error)
	StopMovement(context.Context, config.MovementConnection, config.MovementDevice) error
}

type movementDraft struct {
	view       api.MovementDraft
	owner      string
	revision   api.CatalogRevision
	binding    config.MovementBinding
	credential *ManagedCredential
	device     config.MovementDevice
	key        config.ControlDeviceKey
	checkedAt  time.Time
	testedAt   time.Time
}

func (s *CameraManagementService) movementAllowed(ctx context.Context, id cs.CameraID) bool {
	viewer := s.options.Viewer
	ctx = viewer.captureCatalog(ctx)
	item := viewer.snapshot(ctx).cameras[id]
	return viewer.canConfigureMovement(ctx, item) && (item.ManagedOwner == "" || s.options.Policy.CanManage(ctx))
}

func (s *CameraManagementService) MovementSettings(ctx context.Context, id cs.CameraID) (api.MovementSettings, error) {
	if err := s.acquire(ctx); err != nil {
		return api.MovementSettings{}, err
	}
	defer s.release()
	if !s.movementAllowed(ctx, id) {
		return api.MovementSettings{}, denied()
	}
	viewer := s.options.Viewer
	state := viewer.catalogState.Load()
	item := state.cameras[id]
	result := api.MovementSettings{State: api.FeatureUnconfigured, ReadOnly: item.ManagedOwner == "", CatalogRevision: state.revision}
	if item.Movement != nil {
		result.Driver, result.Port, result.InvertPan = item.Movement.Driver, item.Movement.Connection.Endpoint.Port(), item.Movement.InvertPan
		result.State = api.FeatureVerified
		result.Enabled = item.Actions.Allows(config.ActionMove, principal(ctx))
		if state.ambiguousControls[id] {
			result.State, result.Enabled = api.FeatureNeedsCheck, false
		}
	}
	if record, err := s.settingsTarget(ctx, id); err == nil {
		result.CanReuseSignIn = record.CredentialID != ""
		if binding := record.Movement; binding != nil && binding.NeedsCheck {
			result.Driver, result.Port, result.InvertPan = binding.Driver, binding.Endpoint.Port(), binding.InvertPan
			result.State, result.Enabled = api.FeatureNeedsCheck, false
		}
		if binding := record.Movement; binding != nil {
			result.CheckedAt = binding.CheckedAt
			result.SignIn = "camera"
			if binding.CredentialID != "" {
				result.SignIn = "separate"
			}
		}
	}
	viewer.mu.Lock()
	if item.Movement != nil && item.Movement.Revision != "" && viewer.staleMovement[id] == item.Movement.Revision {
		result.State, result.Enabled = api.FeatureNeedsCheck, false
	}
	if viewer.uncertainMotion[state.deviceKeys[id]] != nil {
		result.State = api.FeatureTemporarilyUnavailable
	}
	viewer.mu.Unlock()
	return result, nil
}

func (s *CameraManagementService) CreateMovementDraft(ctx context.Context, id cs.CameraID, request api.CreateMovementDraftRequest) (api.MovementDraft, error) {
	return s.movementDraftOperation(ctx, id, "", request.Mutation, api.OperationMovementCreate, request, func() (api.MovementDraft, error) {
		viewer := s.options.Viewer
		state := viewer.catalogState.Load()
		if request.CatalogRevision != state.revision {
			return api.MovementDraft{}, api.ManagementFailure(api.CodeCatalogConflict)
		}
		item := state.cameras[id]
		draft := &movementDraft{
			view:  api.MovementDraft{ID: randomManagementID(), CameraID: string(id), Revision: 1, ExpiresAt: time.Now().Add(api.DraftLifetime), State: api.FeatureNeedsCheck, ReadOnly: item.ManagedOwner == ""},
			owner: principal(ctx), revision: state.revision, key: state.deviceKeys[id],
		}
		if draft.view.ID == "" {
			return api.MovementDraft{}, invalid()
		}
		ownerDrafts := 0
		for key, pending := range s.movementDrafts {
			if time.Now().After(pending.view.ExpiresAt) {
				s.discardMovementDraft(key)
				continue
			}
			if pending.owner == draft.owner {
				ownerDrafts++
			}
		}
		if ownerDrafts >= api.MaxOwnerDrafts || len(s.movementDrafts) >= api.MaxDrafts {
			return api.MovementDraft{}, cs.NewError(cs.CodeCapacityExceeded, nil)
		}
		if draft.view.ReadOnly {
			if request.Driver != "" || request.Port != 0 || request.Credentials != nil || request.UseCameraSignIn || request.InvertPan {
				return api.MovementDraft{}, invalid()
			}
			draft.binding = *item.Movement
		} else if err := s.configureMovementDraft(ctx, id, draft, request); err != nil {
			return api.MovementDraft{}, err
		}
		if s.movementDrafts == nil {
			s.movementDrafts = make(map[string]*movementDraft)
		}
		s.movementDrafts[draft.view.ID] = draft
		return draft.view, nil
	})
}

func (s *CameraManagementService) configureMovementDraft(ctx context.Context, id cs.CameraID, draft *movementDraft, request api.CreateMovementDraftRequest) error {
	record, err := s.settingsTarget(ctx, id)
	if err != nil {
		return err
	}
	driver, port := request.Driver, request.Port
	if driver == "" {
		driver = config.MovementONVIF
	}
	if port == 0 {
		port = 2020
	}
	addr, err := netip.ParseAddr(record.Binding.Selected)
	if err != nil || !addr.IsPrivate() || !s.options.Policy.AllowsAddress(addr) {
		return api.ManagementFailure(api.CodeDestinationDenied)
	}
	verifier, ok := s.options.Viewer.movement.adapters[driver].(movementVerifier)
	if !ok {
		return cs.NewError(cs.CodeUnsupported, nil)
	}
	var idForSignIn string
	if request.UseCameraSignIn {
		if request.Credentials != nil || driver != config.MovementONVIF || record.CredentialID == "" {
			return invalid()
		}
		idForSignIn = record.CredentialID
	} else {
		if request.Credentials == nil {
			return api.ManagementFailure(api.CodeCredentialsRequired)
		}
		cred := ManagedCredential{ID: randomManagementID(), Username: []byte(request.Credentials.Username), Password: []byte(request.Credentials.Password)}
		if err := s.options.Secrets.PutDraft(cred); err != nil {
			clear(cred.Username)
			clear(cred.Password)
			return err
		}
		draft.credential, idForSignIn = &cred, cred.ID
	}
	user, password := credentialRefs(idForSignIn)
	connection := config.MovementConnection{Endpoint: netip.AddrPortFrom(addr.Unmap(), port), UsernameRef: user, PasswordRef: password}
	if !verifier.Supports(connection) {
		s.releaseMovementCredential(draft)
		return cs.NewError(cs.CodeUnsupported, nil)
	}
	draft.binding = config.MovementBinding{Driver: driver, Connection: connection, InvertPan: request.InvertPan}
	return nil
}

func (s *CameraManagementService) releaseMovementCredential(d *movementDraft) {
	if d.credential != nil {
		s.options.Secrets.RemoveDraft(d.credential.ID)
		clear(d.credential.Username)
		clear(d.credential.Password)
		d.credential = nil
	}
}

func (s *CameraManagementService) discardMovementDraft(id string) {
	if d := s.movementDrafts[id]; d != nil {
		s.releaseMovementCredential(d)
		delete(s.movementDrafts, id)
	}
}

func (s *CameraManagementService) movementDraftOperation(ctx context.Context, id cs.CameraID, draft string, m api.Mutation, kind api.OperationKind, payload any, call func() (api.MovementDraft, error)) (api.MovementDraft, error) {
	if !s.movementAllowed(ctx, id) {
		return api.MovementDraft{}, denied()
	}
	result, err := s.operationAuthorized(ctx, m, kind, string(id)+"/"+draft, payload, func() (any, error) {
		if !s.movementAllowed(ctx, id) {
			return nil, denied()
		}
		return call()
	})
	if err != nil {
		return api.MovementDraft{}, err
	}
	return result.(api.MovementDraft), nil
}

func (s *CameraManagementService) movementDraftFor(ctx context.Context, id cs.CameraID, draftID string, revision uint64) (*movementDraft, error) {
	draft := s.movementDrafts[draftID]
	if draft == nil || draft.owner != principal(ctx) || draft.view.CameraID != string(id) {
		return nil, denied()
	}
	if !time.Now().Before(draft.view.ExpiresAt) {
		s.discardMovementDraft(draftID)
		return nil, api.ManagementFailure(api.CodeDraftExpired)
	}
	if revision != draft.view.Revision {
		return nil, api.ManagementFailure(api.CodeRevisionConflict)
	}
	if draft.revision != s.options.Viewer.CatalogRevision() {
		return nil, api.ManagementFailure(api.CodeCatalogConflict)
	}
	return draft, nil
}

// movementDeviceKey resolves a verified alias without letting an ambiguous same-pin
// route operate under a second key. A legacy binding can establish an alias at its
// exact authenticated endpoint. Other cross-port identities require device evidence.
func movementDeviceKey(state *catalogSnapshot, id cs.CameraID, d *movementDraft) (config.ControlDeviceKey, error) {
	key := d.device.Identity
	for _, otherID := range state.order {
		other := state.cameras[otherID]
		if otherID == id || other.Movement == nil {
			continue
		}
		binding := other.Movement
		identity := config.ControlDeviceKey(other.Association.Identity)
		if identity == d.device.Identity || (identity == "" && binding.Connection.Endpoint == d.binding.Connection.Endpoint && binding.Driver == d.binding.Driver) {
			if found := state.deviceKeys[otherID]; key != d.device.Identity && key != found {
				return "", cs.NewError(cs.CodeConflict, nil)
			} else {
				key = found
			}
		} else if identity == "" && binding.Connection.Endpoint.Addr() == d.binding.Connection.Endpoint.Addr() {
			return "", cs.NewError(cs.CodeConflict, nil)
		}
	}
	return key, nil
}

func (s *CameraManagementService) CheckMovementDraft(ctx context.Context, id cs.CameraID, draftID string, request api.MovementDraftAction) (api.MovementDraft, error) {
	return s.movementDraftOperation(ctx, id, draftID, request.Mutation, api.OperationMovementCheck, request, func() (api.MovementDraft, error) {
		d, err := s.movementDraftFor(ctx, id, draftID, request.ExpectedRevision)
		if err != nil {
			return api.MovementDraft{}, err
		}
		d.checkedAt, d.testedAt = time.Time{}, time.Time{}
		d.view.Checked, d.view.Tested = false, false
		verifier, ok := s.options.Viewer.movement.adapters[d.binding.Driver].(movementVerifier)
		if !ok {
			return api.MovementDraft{}, cs.NewError(cs.CodeUnsupported, nil)
		}
		ctx, cancel := context.WithTimeout(ctx, min(s.options.Viewer.timeout, 9*time.Second))
		defer cancel()
		d.device, err = verifier.VerifyMovement(ctx, d.binding.Connection)
		if err != nil {
			return api.MovementDraft{}, safeError(err)
		}
		if !config.ValidID(string(d.device.Identity)) || !config.ValidID(d.device.Target) || len(d.device.Firmware) > 512 {
			return api.MovementDraft{}, cs.NewError(cs.CodeUnsupported, nil)
		}
		viewer := s.options.Viewer
		state := viewer.catalogState.Load()
		if !d.view.ReadOnly {
			if d.key, err = movementDeviceKey(state, id, d); err != nil {
				return api.MovementDraft{}, err
			}
		}
		recoveryKey := d.key
		viewer.mu.Lock()
		if current := state.deviceKeys[id]; viewer.uncertainMotion[current] != nil {
			recoveryKey = current
		}
		viewer.mu.Unlock()
		if err = viewer.recoverMotion(ctx, recoveryKey, d.binding, d.device, verifier); err != nil {
			return api.MovementDraft{}, err
		}
		d.checkedAt, d.view.Checked = time.Now(), true
		d.view.Revision++
		return d.view, nil
	})
}

func (s *CameraManagementService) TestMovementDraft(ctx context.Context, id cs.CameraID, draftID string, request api.TestMovementDraftRequest) (api.MovementDraft, error) {
	return s.movementDraftOperation(ctx, id, draftID, request.Mutation, api.OperationMovementTest, request, func() (api.MovementDraft, error) {
		d, err := s.movementDraftFor(ctx, id, draftID, request.ExpectedRevision)
		if err != nil {
			return api.MovementDraft{}, err
		}
		if !request.Direction.Valid() {
			return api.MovementDraft{}, invalid()
		}
		if time.Since(d.checkedAt) > api.TestPassLifetime {
			return api.MovementDraft{}, api.ManagementFailure(api.CodeTestExpired)
		}
		d.view.Tested, d.testedAt = false, time.Time{}
		viewer := s.options.Viewer
		mover := viewer.movement.adapters[d.binding.Driver]
		if err = viewer.runMotion(ctx, id, d.key, d.revision, mover, d.binding, request.Direction, d.device); err != nil {
			return api.MovementDraft{}, err
		}
		d.testedAt, d.view.Tested = time.Now(), true
		d.view.Revision++
		return d.view, nil
	})
}

func (s *CameraManagementService) CancelMovementDraft(ctx context.Context, id cs.CameraID, draftID string, request api.Mutation) (api.MovementDraft, error) {
	return s.movementDraftOperation(ctx, id, draftID, request, api.OperationMovementCancel, request, func() (api.MovementDraft, error) {
		d := s.movementDrafts[draftID]
		if d == nil || d.owner != principal(ctx) || d.view.CameraID != string(id) {
			return api.MovementDraft{}, denied()
		}
		s.discardMovementDraft(draftID)
		return d.view, nil
	})
}

func (s *CameraManagementService) SaveMovementDraft(ctx context.Context, id cs.CameraID, draftID string, request api.SaveMovementDraftRequest) (api.CameraChange, error) {
	if !s.options.Policy.CanManage(ctx) || !s.options.Viewer.canUpdateCredentials(ctx, id) {
		return api.CameraChange{}, denied()
	}
	if err := request.Mutation.Validate(); err != nil {
		return api.CameraChange{}, err
	}
	fingerprint := changeFingerprint(api.OperationMovementSave, id, struct {
		Draft   string
		Request api.SaveMovementDraftRequest
	}{draftID, request})
	if response, found, err := s.replayChange(ctx, request.OperationKey, api.OperationMovementSave, id, fingerprint); found {
		return response, err
	}
	value, err := s.operation(ctx, request.Mutation, api.OperationMovementSave, string(id)+"/"+draftID, request, func() (any, error) {
		if s.options.Repository == nil {
			return nil, storageFailure()
		}
		d, err := s.movementDraftFor(ctx, id, draftID, request.ExpectedRevision)
		if err != nil {
			return nil, err
		}
		if _, err = s.settingsTarget(ctx, id); err != nil {
			return nil, err
		}
		if d.view.ReadOnly || !request.Confirmed || time.Since(d.testedAt) > api.TestPassLifetime {
			return nil, api.ManagementFailure(api.CodeTestExpired)
		}
		next := copyManagedCatalog(s.durable)
		if err := pruneReceipts(&next); err != nil {
			next.Destroy()
			return nil, err
		}
		i := slices.IndexFunc(next.Cameras, func(c ManagedRecord) bool { return c.ID == id })
		record := &next.Cameras[i]
		if old := record.Movement; old != nil && old.CredentialID != "" {
			next.Credentials = slices.DeleteFunc(next.Credentials, func(c ManagedCredential) bool {
				if c.ID == old.CredentialID {
					clear(c.Username)
					clear(c.Password)
					return true
				}
				return false
			})
		}
		bindingID := randomManagementID()
		record.Association = &config.DeviceAssociation{Key: d.key, Identity: string(d.device.Identity), Revision: bindingID}
		checkedAt := d.checkedAt.UTC()
		record.Movement = &ManagedMovement{Driver: d.binding.Driver, Endpoint: d.binding.Connection.Endpoint, InvertPan: d.binding.InvertPan, Revision: bindingID, Firmware: d.device.Firmware, Target: d.device.Target, CheckedAt: &checkedAt}
		if d.credential != nil {
			record.Movement.CredentialID = d.credential.ID
			next.Credentials = append(next.Credentials, copyCredential(*d.credential))
		}
		if request.Enabled {
			if record.Actions == nil {
				record.Actions = make(config.ActionGrants)
			}
			record.Actions[config.ActionMove] = []string{principal(ctx)}
		} else {
			delete(record.Actions, config.ActionMove)
		}
		next.Schema = 2
		next.Receipts = append(next.Receipts, ManagedReceipt{OperationKey: request.OperationKey, Owner: principal(ctx),
			CandidateID: id, Kind: api.OperationMovementSave, Fingerprint: fingerprint, ExpiresAt: time.Now().Add(api.SaveReceiptLifetime)})
		pending, err := s.prepareChange(ctx, next, api.OperationMovementSave, request.OperationKey, catalogChange{camera: id, movement: true})
		if err != nil {
			return nil, err
		}
		pending.releaseAdmission, err = s.options.Viewer.beginMovementChange(id, d.key, d.revision)
		if err != nil {
			pending.catalog.Destroy()
			return nil, err
		}
		pending.draft = draftID
		return s.commitChange(ctx, pending)
	})
	if err != nil {
		return api.CameraChange{}, err
	}
	return value.(api.CameraChange), nil
}
