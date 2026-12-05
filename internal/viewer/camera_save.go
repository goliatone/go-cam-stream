package viewer

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"reflect"
	"slices"
	"time"

	"github.com/goliatone/go-cam-stream/config"
	"github.com/goliatone/go-cam-stream/data/api"
	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
	"github.com/goliatone/go-cam-stream/pkg/camstream/strategies/rtsp"
)

var _ CameraManagement = (*CameraManagementService)(nil)

// pendingCameraSave is the one managed-state change between its commit and its
// publication: a draft save, or a rename or removal of a saved camera. An
// uncertain commit keeps it until recovery establishes the durable state.
type pendingCameraSave struct {
	owner, key, draft string
	kind              api.OperationKind // save, rename or remove
	change            catalogChange     // the saved camera this publication alters
	stopped           int               // sessions a removal closed
	state             ManagedState
	catalog           ManagedCatalog
	merged            config.Catalog
	revision          api.CatalogRevision
	metadataOnly      bool
	promoted          bool
	oldSources        []cs.SourceKey
	releaseAdmission  func()
}

func (p *pendingCameraSave) matches(owner, key string) bool {
	return p != nil && p.owner == owner && p.key == key
}

func copyManagedCatalog(m ManagedCatalog) ManagedCatalog {
	body, _ := json.Marshal(m)
	defer clear(body)
	var out ManagedCatalog
	_ = json.Unmarshal(body, &out)
	if out.Cameras == nil {
		out.Cameras = []ManagedRecord{}
	}
	if out.Credentials == nil {
		out.Credentials = []ManagedCredential{}
	}
	if out.Receipts == nil {
		out.Receipts = []ManagedReceipt{}
	}
	return out
}

// playbackRecord is the common candidate for preview and eventual publication.
// Legacy RTSP records keep their original encoding.
func (d *cameraDraft) playbackRecord() ManagedRecord {
	id := cs.CameraID(d.review.CandidateID)
	return ManagedRecord{ID: id, PhysicalID: cs.PhysicalCameraID(id), Name: d.review.Name,
		Binding: d.binding, Path: d.address.Path, Query: d.address.Query, Source: d.source}
}

func (d *cameraDraft) applyPlaybackEdit(record ManagedRecord) (ManagedRecord, error) {
	record.CredentialID = ""
	if d.credential != nil {
		record.CredentialID = d.credential.ID
	}
	repinned := d.addressChange && (record.Binding.Selected != d.binding.Selected || record.Binding.Port != d.binding.Port)
	if repinned {
		if record.Privacy != nil {
			return ManagedRecord{}, cs.NewError(cs.CodeCameraBusy, nil)
		}
		record.Association = nil
	}
	if d.addressChange {
		record.Binding, record.Path, record.Query = d.binding, d.address.Path, d.address.Query
	}
	if record.Movement != nil && (d.addressChange || record.Movement.CredentialID == "") {
		movement := *record.Movement
		movement.NeedsCheck = true
		if repinned {
			movement.CredentialID, movement.Firmware, movement.Target = "", "", ""
		}
		record.Movement = &movement
	}
	return record, nil
}

// InitializeManagedState is a host-lifetime operation, before HTTP admission.
// The repository must already have established durability under its ownership lock.
func (s *CameraManagementService) InitializeManagedState(ctx context.Context, state ManagedState, repository ...ManagedStateRepository) error {
	if err := s.acquire(ctx); err != nil {
		return err
	}
	defer s.release()
	if len(s.drafts) != 0 || len(s.operations) != 0 || s.options.Viewer.CatalogRevision().RuntimeEpoch != "" {
		return invalid()
	}
	managed, err := DecodeManagedCatalog(state)
	if err != nil {
		return err
	}
	keep := false
	defer func() {
		if !keep {
			managed.Destroy()
		}
	}()
	if len(managed.Cameras) != 0 && !s.options.Core.SupportsStrategy(rtsp.ID) {
		return cs.NewError(cs.CodeUnsupported, nil)
	}
	base := s.options.Base
	if prepare := s.options.PrepareBase; prepare != nil {
		base, err = prepare(ctx, managed.RemovedStartup)
		if err != nil {
			return err
		}
	}
	// Unresolvable YAML cameras still need to be listed so managers can remove them.
	bindings, err := s.resolveBaseBindings(ctx, managed.startupCatalog(base).Cameras, false)
	if err != nil {
		return err
	}
	merged, err := MergeManagedCatalog(ctx, base, managed, bindings, s.options.MaxSources)
	if err != nil {
		return err
	}
	identities := NewIdentityIndex()
	for _, r := range managed.Cameras {
		if err = identities.Observe(string(r.ID), r.Binding); err != nil {
			return err
		}
	}
	if err = s.options.Viewer.publishCatalog(merged, api.CatalogRevision{RuntimeEpoch: s.epoch, Generation: 1}, s.options.Policy.Managers(), catalogChange{initial: true}, func() error { return s.options.Secrets.Publish(managed.Credentials) }); err != nil {
		return err
	}
	if len(repository) > 0 {
		s.options.Repository = repository[0]
	}
	s.durable.Destroy()
	s.durable = managed
	s.options.Viewer.restorePatrolMotion(managed.Cameras)
	s.options.Base = base
	s.stateRevision = state.Revision
	s.identities = identities
	keep = true
	return nil
}

func saveFingerprint(r api.SaveCameraRequest) string {
	body, _ := json.Marshal(r)
	sum := sha256.Sum256(body)
	return hex.EncodeToString(sum[:])
}
func (s *CameraManagementService) savedCamera(ctx context.Context, key string) (*ManagedRecord, error) {
	var receiptCamera cs.CameraID
	for _, receipt := range s.durable.Receipts {
		if receipt.isSave() && receipt.Owner == principal(ctx) && receipt.OperationKey == key {
			receiptCamera = receipt.CandidateID
			break
		}
	}
	for i := range s.durable.Cameras {
		r := &s.durable.Cameras[i]
		if r.Creator == principal(ctx) && (r.CreationKey == key || r.ID == receiptCamera) {
			if _, err := s.options.Viewer.require(ctx, r.ID, "default", view); err != nil {
				return nil, err
			}
			return r, nil
		}
	}
	return nil, nil
}
func (s *CameraManagementService) saveResponse(r *ManagedRecord, operationKey string) api.SaveCameraResponse {
	return api.SaveCameraResponse{CameraID: string(r.ID), CatalogRevision: s.options.Viewer.CatalogRevision(), CredentialsUpdated: operationKey != r.CreationKey}
}
func (s *CameraManagementService) replaySave(ctx context.Context, r api.SaveCameraRequest) (api.SaveCameraResponse, bool, error) {
	if receipt := s.receipt(principal(ctx), r.OperationKey); receipt != nil && !receipt.isSave() {
		return api.SaveCameraResponse{}, true, api.ManagementFailure(api.CodeOperationConflict)
	}
	if s.removedCamera(principal(ctx), r.OperationKey) != nil {
		return api.SaveCameraResponse{}, true, api.ManagementFailure(api.CodeReceiptExpired)
	}
	record, err := s.savedCamera(ctx, r.OperationKey)
	if err != nil {
		return api.SaveCameraResponse{}, true, err
	}
	if record == nil {
		return api.SaveCameraResponse{}, false, nil
	}
	for _, receipt := range s.durable.Receipts {
		if receipt.isSave() && receipt.Owner == principal(ctx) && receipt.OperationKey == r.OperationKey {
			if receipt.Fingerprint != saveFingerprint(r) {
				return api.SaveCameraResponse{}, true, api.ManagementFailure(api.CodeOperationConflict)
			}
			if time.Now().Before(receipt.ExpiresAt) {
				return s.saveResponse(record, r.OperationKey), true, nil
			}
		}
	}
	return api.SaveCameraResponse{}, true, api.ManagementFailure(api.CodeReceiptExpired)
}

func (s *CameraManagementService) SaveCamera(ctx context.Context, r api.SaveCameraRequest) (api.SaveCameraResponse, error) {
	if err := r.Mutation.Validate(); err != nil {
		return api.SaveCameraResponse{}, err
	}
	if err := s.acquire(ctx); err != nil {
		return api.SaveCameraResponse{}, err
	}
	if s.pendingSave.matches(principal(ctx), r.OperationKey) && s.options.Policy.CanManage(ctx) {
		// If recovery is still pending, the operation cache checks the request
		// fingerprint and returns the original outcome.
		_ = s.recoverSave(ctx)
	}
	draft := s.drafts[r.DraftID]
	// A sign-in change keeps its pinned address; an address change is checked
	// against fresh base identities like a new camera.
	rotation := draft != nil && draft.owner == principal(ctx) && draft.review.CredentialUpdate && !draft.addressChange
	response, found, replayErr := s.replaySave(ctx, r)
	startup := s.durable.startupCatalog(s.options.Base).Cameras
	s.release()
	if found {
		return response, replayErr
	}
	if err := s.options.Policy.Require(ctx); err != nil {
		return api.SaveCameraResponse{}, err
	}
	// Cached failures/replies need no DNS. New mutations resolve outside the gate.
	s.opMu.Lock()
	known := s.operations[principal(ctx)+"\x00"+r.OperationKey] != nil
	s.opMu.Unlock()
	var bindings []AddressBinding
	var err error
	observed := time.Now()
	if !known && !rotation {
		bindings, err = s.resolveBaseBindings(ctx, startup, true)
		if err != nil {
			return api.SaveCameraResponse{}, err
		}
		observed = time.Now()
	}
	value, err := s.operation(ctx, r.Mutation, api.OperationSave, r.DraftID, r, func() (any, error) {
		if s.options.Repository == nil {
			return nil, storageFailure()
		}
		if !rotation && time.Since(observed) > 5*time.Second {
			return nil, api.ManagementFailure(api.CodeIdentityUnverified)
		}
		if r.CatalogRevision != s.options.Viewer.CatalogRevision() {
			return nil, api.ManagementFailure(api.CodeCatalogConflict)
		}
		d, e := s.ownedDraft(ctx, r.DraftID)
		if e != nil {
			return nil, e
		}
		if d.review.Revision != r.ExpectedRevision {
			return nil, api.ManagementFailure(api.CodeRevisionConflict)
		}
		if d.review.State != api.DraftTested || d.review.Test == nil || d.review.Test.Cleanup != api.CleanupConfirmed || d.testOutcome != api.TestPassed || d.passedAt.IsZero() || time.Since(d.passedAt) > api.TestPassLifetime {
			return nil, api.ManagementFailure(api.CodeTestExpired)
		}
		if d.review.Authentication == api.AuthenticationCredentials && d.credential == nil {
			return nil, api.ManagementFailure(api.CodeCredentialsRequired)
		}
		var previous ManagedRecord
		if d.review.CredentialUpdate {
			previous, e = s.credentialTarget(ctx, d)
			if e != nil {
				return nil, e
			}
		}
		if e = s.reserveDraft(ctx, d); e != nil {
			return nil, e
		}
		next := copyManagedCatalog(s.durable)
		retained := false
		defer func() {
			if !retained {
				next.Destroy()
			}
		}()
		if e = pruneReceipts(&next); e != nil {
			return nil, e
		}
		var record ManagedRecord
		if d.review.CredentialUpdate {
			record, e = d.applyPlaybackEdit(previous)
			if e != nil {
				return nil, e
			}
			record.ConnectionRevision = randomManagementID()
			for i := range next.Cameras {
				if next.Cameras[i].ID == record.ID {
					next.Cameras[i] = record
					break
				}
			}
			next.Credentials = slices.DeleteFunc(next.Credentials, func(old ManagedCredential) bool {
				discard := old.ID == previous.CredentialID ||
					(previous.Movement != nil && record.Movement != nil &&
						old.ID == previous.Movement.CredentialID && old.ID != record.Movement.CredentialID)
				if discard {
					clear(old.Username)
					clear(old.Password)
				}
				return discard
			})
		} else {
			record = d.playbackRecord()
			record.Creator, record.CreationKey, record.CreatedAt = d.owner, r.OperationKey, time.Now()
			if d.credential != nil {
				record.CredentialID = d.credential.ID
			}
			next.Cameras = append(next.Cameras, record)
		}
		if record.requiresV2() || record.Source != "" {
			next.Schema = 2
		}
		compiled, e := compileManaged(ctx, record)
		if e != nil {
			return nil, e
		}
		// A concurrent rename is allowed. Playback must match the candidate
		// whose preview passed before Save will publish it.
		if !reflect.DeepEqual(compiled.Camera.Config, d.camera.Config) {
			return nil, api.ManagementFailure(api.CodeTestExpired)
		}
		if d.credential != nil {
			next.Credentials = append(next.Credentials, copyCredential(*d.credential))
		}
		next.Receipts = append(next.Receipts, ManagedReceipt{OperationKey: r.OperationKey, Owner: d.owner, CandidateID: record.ID, Fingerprint: saveFingerprint(r), ExpiresAt: time.Now().Add(api.SaveReceiptLifetime)})
		merged, e := MergeManagedCatalog(ctx, s.options.Base, next, bindings, s.options.MaxSources)
		if e != nil {
			return nil, e
		}
		revision := s.options.Viewer.CatalogRevision()
		revision.Generation++
		var change catalogChange
		if d.review.CredentialUpdate {
			change = catalogChange{camera: record.ID, credentials: true, address: d.addressChange}
		}
		if e = s.options.Viewer.checkCatalog(merged, revision, s.options.Policy.Managers(), change); e != nil {
			return nil, e
		}
		body, e := json.Marshal(next)
		if e != nil {
			return nil, storageFailure()
		}
		pending := &pendingCameraSave{owner: d.owner, key: r.OperationKey, draft: d.review.ID, kind: api.OperationSave, state: ManagedState{Revision: s.stateRevision + 1, CommitID: randomManagementID(), Payload: body}, catalog: next, merged: merged, revision: revision, change: change}
		if d.review.CredentialUpdate {
			var oldSource cs.SourceKey
			pending.releaseAdmission, oldSource, e = s.prepareCredentialUpdate(ctx, d, previous)
			if oldSource != "" {
				pending.oldSources = []cs.SourceKey{oldSource}
			}
			if e != nil {
				clear(body)
				return nil, e
			}
		}
		s.pendingSave = pending
		retained = true
		d.review.State = api.DraftSaving
		commitCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
		defer cancel()
		outcome, commitErr := s.options.Repository.Commit(commitCtx, s.stateRevision, pending.state)
		if outcome == CommitNotCommitted {
			s.abandonSave()
			if commitErr == nil {
				commitErr = storageFailure()
			}
			return nil, commitErr
		}
		if outcome != CommitDurable || commitErr != nil {
			return nil, unknownSave()
		}
		if e = s.publishSave(); e != nil {
			return nil, unknownSave()
		}
		return s.saveResponse(&record, r.OperationKey), nil
	})
	if err != nil {
		return api.SaveCameraResponse{}, err
	}
	return value.(api.SaveCameraResponse), nil
}

func (s *CameraManagementService) publishSave() error {
	p := s.pendingSave
	if p == nil {
		return nil
	}
	if p.metadataOnly {
		s.publishManagedState(p)
		return nil
	}
	var d *cameraDraft
	if p.kind == api.OperationSave {
		if d = s.drafts[p.draft]; d == nil {
			return unknownSave()
		}
	}
	if err := s.options.Viewer.publishCatalog(p.merged, p.revision, s.options.Policy.Managers(), p.change, func() error {
		if err := s.options.Secrets.Publish(p.catalog.Credentials); err != nil {
			return err
		}
		for _, source := range p.oldSources {
			if err := s.options.Core.DiscardPreparedSource(source); err != nil {
				return err
			}
		}
		if p.change.remove {
			camera := s.options.Viewer.catalogState.Load().cameras[p.change.camera]
			if camera.ManagedOwner != "" {
				s.identities.Forget(string(p.change.camera))
			} else if physical := camera.Camera.PhysicalID; !slices.ContainsFunc(p.merged.Cameras, func(other config.CatalogCamera) bool {
				return other.Camera.PhysicalID == physical
			}) {
				s.identities.Forget(string(physical))
			}
		}
		if d != nil && !p.promoted && (p.change.camera == "" || p.change.address) {
			promote := s.identities.Promote
			if p.change.address {
				promote = s.identities.Replace
			}
			if err := promote(d.review.ID, d.review.CandidateID, d.binding); err != nil {
				return err
			}
			p.promoted = true
		}
		return nil
	}); err != nil {
		return err
	}
	s.publishManagedState(p)
	if p.kind == api.OperationMovementSave {
		s.discardMovementDraft(p.draft)
	}
	if d != nil {
		d.review.State = api.DraftSaved
		s.discardCredential(d)
		if p.releaseAdmission != nil {
			s.identities.Release(d.review.ID)
		}
		s.releaseFence(d)
	}
	if p.releaseAdmission != nil {
		p.releaseAdmission()
	}
	return nil
}
func (s *CameraManagementService) publishManagedState(p *pendingCameraSave) {
	s.durable.Destroy()
	s.durable = p.catalog
	s.stateRevision = p.state.Revision
	clear(p.state.Payload)
	s.pendingSave = nil
}

func (s *CameraManagementService) abandonSave() {
	p := s.pendingSave
	if p == nil {
		return
	}
	if d := s.drafts[p.draft]; d != nil && p.kind == api.OperationSave {
		s.releaseFence(d)
		d.review.State = api.DraftTested
		if time.Since(d.passedAt) > api.TestPassLifetime {
			d.failTest(api.ManagementFailure(api.CodeTestExpired))
			d.review.State = api.DraftReady
			d.review.Test.Stage = api.TestFailed
			s.identities.Release(d.review.ID)
		}
		if time.Now().After(d.review.ExpiresAt) {
			d.cancelTest()
			d.review.State = api.DraftExpired
			d.review.Test.Stage = api.TestCanceled
			s.identities.Release(d.review.ID)
			s.discardCredential(d)
		}
	}
	p.catalog.Destroy()
	clear(p.state.Payload)
	s.pendingSave = nil
	if p.releaseAdmission != nil {
		p.releaseAdmission()
	}
}
func (s *CameraManagementService) recoverSave(ctx context.Context) error {
	p := s.pendingSave
	if p == nil {
		return nil
	}
	state, outcome, err := s.options.Repository.Recover(ctx)
	defer clear(state.Payload)
	if err != nil || outcome == CommitUnknown {
		return unknownSave()
	}
	var response any
	var resultErr error
	if outcome == CommitDurable && sameManagedState(state, p.state) {
		if err = s.publishSave(); err != nil {
			return unknownSave()
		}
		if p.metadataOnly {
			return nil
		}
		if p.kind == api.OperationSave {
			record, e := s.savedCamera(WithPrincipal(ctx, p.owner), p.key)
			if e != nil || record == nil {
				return unknownSave()
			}
			response = s.saveResponse(record, p.key)
		} else {
			response = s.changeResponse(p.change.camera, p.change.remove, p.stopped)
		}
	} else if outcome == CommitNotCommitted && state.Revision == s.stateRevision {
		s.abandonSave()
		resultErr = storageFailure()
	} else {
		return unknownSave()
	}
	if p.metadataOnly {
		return nil
	}
	s.opMu.Lock()
	if op := s.operations[p.owner+"\x00"+p.key]; op != nil {
		settleManagementOperation(op, response, resultErr)
	}
	s.opMu.Unlock()
	return nil
}

// receipt finds the durable receipt for an owner's operation key, of any kind.
func (s *CameraManagementService) receipt(owner, key string) *ManagedReceipt {
	for i := range s.durable.Receipts {
		if r := &s.durable.Receipts[i]; r.Owner == owner && r.OperationKey == key {
			return r
		}
	}
	return nil
}

// pruneReceipts drops expired receipts and the tombstones no remaining receipt
// names, and leaves room for one more of each.
func pruneReceipts(next *ManagedCatalog) error {
	receipts := next.Receipts[:0]
	named := map[cs.CameraID]bool{}
	for _, receipt := range next.Receipts {
		if time.Now().Before(receipt.ExpiresAt) {
			receipts = append(receipts, receipt)
			named[receipt.CandidateID] = true
		}
	}
	next.Receipts = receipts
	next.Removed = slices.DeleteFunc(next.Removed, func(t ManagedTombstone) bool { return !named[t.ID] })
	if len(next.Removed) == 0 {
		next.Removed = nil
	}
	if len(next.Receipts) >= api.MaxSaveReceipts {
		return cs.NewError(cs.CodeCapacityExceeded, nil)
	}
	return nil
}

// removedCamera reports a tombstone for a creation key, so a replay of a
// removed camera's creation stays answerable without creating it again.
func (s *CameraManagementService) removedCamera(owner, key string) *ManagedTombstone {
	for i := range s.durable.Removed {
		if t := &s.durable.Removed[i]; t.Creator == owner && t.CreationKey == key {
			return t
		}
	}
	return nil
}

// RuntimeEpoch identifies this host lifetime, including source recovery.
func (s *CameraManagementService) RuntimeEpoch() string { return s.epoch }
