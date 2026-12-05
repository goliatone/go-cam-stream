package viewer

import (
	"context"
	"encoding/json"

	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
)

// PrepareManagedRollback writes state readable by pre-rotation hosts. Its
// caller owns the stopped installation and the repository's exclusive lock.
func PrepareManagedRollback(ctx context.Context, store ManagedStateRepository, targets ...string) (int, error) {
	target := "pre-rotation"
	if len(targets) != 0 {
		target = targets[0]
	}
	if len(targets) > 1 || (target != "v1" && target != "pre-rotation") {
		return 0, invalid()
	}
	state, err := store.Load(ctx)
	if err != nil {
		return 0, err
	}
	defer clear(state.Payload)
	catalog, err := DecodeManagedCatalog(state)
	if err != nil {
		return 0, err
	}
	defer catalog.Destroy()

	if len(catalog.RemovedStartup) != 0 {
		return 0, cs.NewError(cs.CodeUnsupported, nil)
	}
	for i := range catalog.Cameras {
		if catalog.Cameras[i].requiresV2() {
			return 0, cs.NewError(cs.CodeUnsupported, nil)
		}
		// Older app versions can read the same playback configuration without the UI label.
		catalog.Cameras[i].Source = ""
	}
	changed := catalog.Schema != 0
	catalog.Schema = 0
	removed := 0
	if target == "pre-rotation" {
		var legacyChanged bool
		removed, legacyChanged = preparePreRotation(&catalog)
		changed = changed || legacyChanged
	}
	if !changed {
		return 0, nil
	}
	payload, err := json.Marshal(catalog)
	if err != nil {
		return 0, storageFailure()
	}
	defer clear(payload)
	next := ManagedState{Revision: state.Revision + 1, CommitID: randomManagementID(), Payload: payload}
	outcome, err := store.Commit(ctx, state.Revision, next)
	if outcome == CommitUnknown {
		selected, recovered, recoverErr := store.Recover(ctx)
		defer clear(selected.Payload)
		if recoverErr == nil && recovered == CommitDurable && sameManagedState(selected, next) {
			return removed, nil
		}
		return 0, unknownSave()
	}
	if err != nil {
		return 0, err
	}
	if outcome != CommitDurable {
		return 0, storageFailure()
	}
	return removed, nil
}

func preparePreRotation(catalog *ManagedCatalog) (int, bool) {
	anchors := make(map[cs.CameraID]string, len(catalog.Cameras))
	changed := len(catalog.Removed) != 0
	for i := range catalog.Cameras {
		camera := &catalog.Cameras[i]
		anchors[camera.ID] = camera.CreationKey
		if camera.ConnectionRevision != "" {
			changed = true
			camera.ConnectionRevision = ""
		}
	}
	creationReceipts := catalog.Receipts[:0]
	for _, receipt := range catalog.Receipts {
		if receipt.OperationKey == anchors[receipt.CandidateID] {
			creationReceipts = append(creationReceipts, receipt)
		}
	}
	removed := len(catalog.Receipts) - len(creationReceipts)
	catalog.Receipts, catalog.Removed = creationReceipts, nil
	return removed, changed || removed != 0
}
