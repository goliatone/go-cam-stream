package viewer

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/netip"
	"slices"

	"github.com/goliatone/go-cam-stream/config"
	"github.com/goliatone/go-cam-stream/data/api"
	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
)

const maxViewpointHistory = 64

type managedViewpoints struct {
	Revision uint64           `json:"revision"`
	Items    []savedViewpoint `json:"items,omitempty"`
	Writes   []viewpointWrite `json:"writes,omitempty"`
}

type savedViewpoint struct {
	ID     string              `json:"id"`
	Name   string              `json:"name"`
	Scope  string              `json:"scope"`
	Remote config.DevicePreset `json:"remote"`
}

func (p savedViewpoint) view() api.Viewpoint {
	return api.Viewpoint{ID: p.ID, Name: p.Name, Managed: true}
}

type viewpointWrite struct {
	Revision        uint64                  `json:"revision"`
	Operation       api.Mutation            `json:"operation"`
	Fingerprint     string                  `json:"fingerprint"`
	Endpoint        netip.AddrPort          `json:"endpoint"`
	BindingRevision string                  `json:"binding_revision"`
	Item            savedViewpoint          `json:"item"`
	Remove          bool                    `json:"remove,omitempty"`
	Done            bool                    `json:"done,omitempty"`
	Refusal         cs.ErrorCode            `json:"refusal,omitempty"`
	Recovery        api.ManagementErrorCode `json:"recovery,omitempty"`
	Acknowledged    string                  `json:"acknowledged_token,omitempty"`
	Before          []string                `json:"before,omitempty"`
}

func markerFor(id string) string { return "CS" + id[:22] }

func isViewpointMarker(name string) bool {
	if len(name) != 24 || name[:2] != "CS" {
		return false
	}
	_, err := hex.DecodeString(name[2:])
	return err == nil
}

func savedViewpointID(id string) bool {
	decoded, err := hex.DecodeString(id)
	return err == nil && len(decoded) == 16
}

func (p savedViewpoint) valid(pendingCreate bool) bool {
	if !savedViewpointID(p.ID) || !api.ValidViewpointName(p.Name) || !config.ValidID(p.Scope) ||
		p.Remote.Name != markerFor(p.ID) {
		return false
	}
	if pendingCreate {
		return p.Remote.Token == ""
	}
	return p.Remote.Token != "" && len(p.Remote.Token) <= 128 && p.Remote.Position.Valid()
}

func (v managedViewpoints) valid() bool {
	if v.Revision == 0 || len(v.Items) > maxViewpointHistory || len(v.Writes) > maxViewpointHistory {
		return false
	}
	ids := map[string]bool{}
	for _, item := range v.Items {
		if !item.valid(false) || ids[item.ID] {
			return false
		}
		ids[item.ID] = true
	}
	keys := map[api.Mutation]bool{}
	var previous uint64
	for _, change := range v.Writes {
		if change.Operation.Validate() != nil || !config.ValidID(change.BindingRevision) ||
			change.Revision <= previous || change.Revision > v.Revision ||
			!config.ValidID(change.Fingerprint) || keys[change.Operation] || len(change.Before) > maxViewpointHistory ||
			!change.Endpoint.Addr().IsPrivate() || change.Endpoint.Port() == 0 || len(change.Acknowledged) > 128 ||
			(change.Refusal != "" && (!change.Done || !definitePresetRefusal(change.Refusal))) ||
			(change.Recovery != "" && (!change.Done || change.Refusal != "" ||
				(change.Recovery != api.CodeViewpointNotApplied && change.Recovery != api.CodeViewpointUnverified))) ||
			!change.Item.valid((!change.Done || change.Refusal != "" || change.Recovery != "") && !change.Remove) {
			return false
		}
		keys[change.Operation], previous = true, change.Revision
	}
	return true
}

func viewpointHash(v any) string {
	encoded, _ := json.Marshal(v)
	sum := sha256.Sum256(encoded)
	return hex.EncodeToString(sum[:])
}

func viewpointScope(device config.MovementDevice) string { return viewpointHash(device) }

func (v *managedViewpoints) write(m api.Mutation) *viewpointWrite {
	if v == nil {
		return nil
	}
	for i, op := range v.Writes {
		if op.Operation == m {
			return &v.Writes[i]
		}
	}
	return nil
}

func (v *managedViewpoints) pending(scope string) *viewpointWrite {
	if v == nil {
		return nil
	}
	for i, op := range v.Writes {
		if !op.Done && op.Item.Scope == scope {
			return &v.Writes[i]
		}
	}
	return nil
}

func (v *managedViewpoints) add(change viewpointWrite) bool {
	if change.Revision == 0 || change.Revision != v.Revision+1 {
		return false
	}
	if len(v.Writes) == maxViewpointHistory {
		oldest := slices.IndexFunc(v.Writes, func(op viewpointWrite) bool { return op.Done })
		if oldest == -1 {
			return false
		}
		v.Writes = slices.Delete(v.Writes, oldest, oldest+1)
	}
	v.Writes = append(v.Writes, change)
	v.Revision = change.Revision
	return true
}
