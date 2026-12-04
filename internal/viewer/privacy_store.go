package viewer

import (
	"context"
	"encoding/hex"
	"encoding/json"

	"github.com/goliatone/go-cam-stream/config"
	"github.com/goliatone/go-cam-stream/data/api"
	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
)

func decodePrivacyRecords(state ManagedState) (map[cs.CameraID]privacyRecord, error) {
	records := make(map[cs.CameraID]privacyRecord)
	if len(state.Payload) == 0 {
		return records, nil
	}
	if !uniqueJSON(state.Payload) || json.Unmarshal(state.Payload, &records) != nil || records == nil || len(records) > 128 {
		return nil, storageFailure()
	}
	for id, record := range records {
		stamp, err := hex.DecodeString(record.Stamp)
		if !config.ValidID(string(id)) || err != nil || len(stamp) != 32 || record.Revision == 0 || !record.Phase.Valid() {
			return nil, storageFailure()
		}
		if op := record.Intent; op != nil {
			if !config.ValidLogin(op.Actor) || op.Expected >= record.Revision || op.Generation == 0 ||
				(api.Mutation{OperationKey: op.Key, RuntimeEpoch: op.Epoch}).Validate() != nil ||
				op.Outcome != privacyUnresolved && op.Outcome != "applied" && op.Outcome != "not_applied" {
				return nil, storageFailure()
			}
		}
	}
	return records, nil
}

func (s *PrivacyService) record(ctx context.Context, id cs.CameraID) (privacyRecord, error) {
	s.storeMu.Lock()
	defer s.storeMu.Unlock()
	state, _, err := s.store.Recover(ctx)
	if err != nil {
		return privacyRecord{}, err
	}
	records, err := decodePrivacyRecords(state)
	return records[id], err
}

func (s *PrivacyService) save(ctx context.Context, id cs.CameraID, record privacyRecord) error {
	s.storeMu.Lock()
	defer s.storeMu.Unlock()
	state, _, err := s.store.Recover(ctx)
	if err != nil {
		return err
	}
	records, err := decodePrivacyRecords(state)
	if err != nil {
		return err
	}
	if record.Revision != records[id].Revision+1 {
		return api.ManagementFailure(api.CodeCatalogConflict)
	}
	records[id] = record
	body, err := json.Marshal(records)
	if err != nil {
		return storageFailure()
	}
	key := randomManagementID()
	if key == "" {
		return cs.NewError(cs.CodeInternal, nil)
	}
	newState := ManagedState{Revision: state.Revision + 1, CommitID: key, Payload: body}
	outcome, err := s.store.Commit(ctx, state.Revision, newState)
	if outcome == CommitUnknown {
		recovery, cancel := context.WithTimeout(context.WithoutCancel(ctx), s.viewer.timeout)
		defer cancel()
		durable, _, recoverErr := s.store.Recover(recovery)
		if recoverErr == nil && durable.CommitID == key {
			return nil
		}
	}
	if err != nil {
		return err
	}
	if outcome != CommitDurable {
		return storageFailure()
	}
	return nil
}
