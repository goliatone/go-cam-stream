package viewer

import (
	"context"
	"slices"
	"strings"
	"time"

	"github.com/goliatone/go-cam-stream/config"
	"github.com/goliatone/go-cam-stream/data/api"
	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
)

type viewpointAdapter interface {
	ListPresets(context.Context, config.MovementBinding) (config.PresetInventory, error)
	CreatePreset(context.Context, config.MovementBinding, string) (string, error)
	RecallPreset(context.Context, config.MovementBinding, config.DevicePreset) (config.MovementDevice, error)
	RemovePreset(context.Context, config.MovementBinding, config.DevicePreset) error
}

type viewpointTarget struct {
	id       cs.CameraID
	revision api.CatalogRevision
	binding  config.MovementBinding
	key      config.ControlDeviceKey
	adapter  viewpointAdapter
}

func (s *CameraManagementService) viewpointTarget(ctx context.Context, id cs.CameraID) (viewpointTarget, error) {
	v := s.options.Viewer
	ctx = v.captureCatalog(ctx)
	state := v.snapshot(ctx)
	target := v.movementTarget(ctx, state.cameras[id])
	if target.mover == nil {
		return viewpointTarget{}, denied()
	}
	adapter, ok := target.mover.(viewpointAdapter)
	if !ok {
		return viewpointTarget{}, cs.NewError(cs.CodeUnsupported, nil)
	}
	return viewpointTarget{id: id, revision: state.revision, key: state.deviceKeys[id], adapter: adapter, binding: target.binding}, nil
}

func (t viewpointTarget) run(ctx context.Context, v *CameraService, run func(context.Context) (config.MovementDevice, error)) error {
	return v.runControl(ctx, t.id, t.key, t.revision, t.binding, t.binding.Device, false, run)
}

func (s *CameraManagementService) viewpointsFor(id cs.CameraID) *managedViewpoints {
	for _, record := range s.durable.Cameras {
		if record.ID == id {
			return record.Viewpoints
		}
	}
	return nil
}

func (s *CameraManagementService) readViewpointState(ctx context.Context, id cs.CameraID) (*managedViewpoints, error) {
	var stored *managedViewpoints
	err := s.withControlState(ctx, false, func() error {
		stored = s.viewpointsFor(id)
		return nil
	})
	return stored, err
}

type listedViewpoint struct {
	item   api.Viewpoint
	remote config.DevicePreset
}

func listViewpoints(id cs.CameraID, stored *managedViewpoints, inventory config.PresetInventory) []listedViewpoint {
	items := make([]listedViewpoint, 0, len(inventory.Presets))
	scope := viewpointScope(inventory.Device)
	for _, remote := range inventory.Presets {
		var item api.Viewpoint
		if stored != nil {
			if pending := stored.pending(scope); pending != nil && !pending.Remove && pending.Item.Remote.Name == remote.Name {
				continue
			}
			if own := slices.IndexFunc(stored.Items, func(p savedViewpoint) bool { return p.Scope == scope && p.Remote == remote }); own != -1 {
				item = stored.Items[own].view()
			}
		}
		if item.ID == "" {
			name := strings.TrimSpace(remote.Name)
			if !api.ValidViewpointName(name) || isViewpointMarker(name) {
				name = "Camera viewpoint"
			}
			item = api.Viewpoint{ID: viewpointHash(struct {
				Camera cs.CameraID
				Scope  string
				Preset config.DevicePreset
			}{id, scope, remote}), Name: name}
		}
		items = append(items, listedViewpoint{item, remote})
	}
	return items
}

func (s *CameraManagementService) Viewpoints(ctx context.Context, id cs.CameraID) (api.ViewpointList, error) {
	target, err := s.viewpointTarget(ctx, id)
	if err != nil {
		return api.ViewpointList{}, err
	}
	result := api.ViewpointList{CatalogRevision: target.revision, Viewpoints: []api.Viewpoint{}}
	err = target.run(ctx, s.options.Viewer, func(ctx context.Context) (config.MovementDevice, error) {
		stored, err := s.readViewpointState(ctx, id)
		if err != nil {
			return config.MovementDevice{}, err
		}
		inventory, err := target.inventory(ctx)
		if err != nil {
			return inventory.Device, safeError(err)
		}
		result.Capacity = inventory.Capacity
		result.CanManage = s.canWriteViewpoints(ctx, target)
		if stored != nil {
			result.Revision = stored.Revision
			if result.CanManage {
				if pending := stored.pending(viewpointScope(inventory.Device)); pending != nil {
					result.Pending = &pending.Operation
				}
			}
		}
		for _, preset := range listViewpoints(id, stored, inventory) {
			result.Viewpoints = append(result.Viewpoints, preset.item)
		}
		return inventory.Device, ctx.Err()
	})
	if err != nil {
		return api.ViewpointList{}, err
	}
	s.rememberViewpoints(id, result)
	return result, nil
}

func (s *CameraManagementService) RecallViewpoint(ctx context.Context, id cs.CameraID, ref string, request api.ViewpointAction) (api.Viewpoint, error) {
	if !config.ValidID(ref) {
		return api.Viewpoint{}, invalid()
	}
	if _, err := s.viewpointTarget(ctx, id); err != nil {
		return api.Viewpoint{}, err
	}
	value, err := s.operationAuthorized(ctx, request.Mutation, api.OperationViewpointRecall, string(id), struct {
		Ref     string
		Request api.ViewpointAction
	}{ref, request}, func() (any, error) {
		target, err := s.viewpointTarget(ctx, id)
		if err != nil {
			return nil, err
		}
		if request.CatalogRevision != target.revision {
			return nil, api.ManagementFailure(api.CodeCatalogConflict)
		}
		if err = s.options.Viewer.interruptPatrol(ctx, target.key, api.PatrolManualOverride); err != nil {
			return nil, err
		}
		return s.recallVerifiedViewpoint(ctx, target, ref, nil)
	})
	if err != nil {
		return api.Viewpoint{}, err
	}
	return value.(api.Viewpoint), nil
}

func (s *CameraManagementService) recallVerifiedViewpoint(ctx context.Context, target viewpointTarget, ref string, before func(context.Context) error) (api.Viewpoint, error) {
	var result api.Viewpoint
	err := s.options.Viewer.runControl(ctx, target.id, target.key, target.revision, target.binding, target.binding.Device, true, func(ctx context.Context) (config.MovementDevice, error) {
		stored, err := s.readViewpointState(ctx, target.id)
		if err != nil {
			return config.MovementDevice{}, err
		}
		inventory, err := target.inventory(ctx)
		if err != nil {
			return inventory.Device, safeError(err)
		}
		items := listViewpoints(target.id, stored, inventory)
		i := slices.IndexFunc(items, func(v listedViewpoint) bool { return v.item.ID == ref })
		if i == -1 {
			return inventory.Device, cs.NewError(cs.CodeNotFound, nil)
		}
		if before != nil {
			if err = before(ctx); err != nil {
				return inventory.Device, err
			}
		}
		if err = ctx.Err(); err != nil {
			return inventory.Device, err
		}
		result = items[i].item
		device, err := target.adapter.RecallPreset(ctx, target.boundTo(inventory.Device), items[i].remote)
		return device, safeError(err)
	})
	return result, err
}

func (t viewpointTarget) inventory(ctx context.Context) (config.PresetInventory, error) {
	inventory, err := t.adapter.ListPresets(ctx, t.binding)
	if err != nil {
		return inventory, err
	}
	if inventory.Device.Identity == "" || inventory.Device.Target == "" || !t.binding.Device.Accepts(inventory.Device) ||
		inventory.Capacity < 1 || inventory.Capacity > maxViewpointHistory || len(inventory.Presets) > inventory.Capacity {
		return inventory, cs.NewError(cs.CodeSourceUnavailable, nil)
	}
	tokens := map[string]bool{}
	for _, preset := range inventory.Presets {
		if preset.Token == "" || len(preset.Token) > 128 || tokens[preset.Token] || !preset.Position.Valid() {
			return inventory, cs.NewError(cs.CodeSourceUnavailable, nil)
		}
		tokens[preset.Token] = true
	}
	return inventory, nil
}

func (t viewpointTarget) boundTo(device config.MovementDevice) config.MovementBinding {
	binding := t.binding
	binding.Device = device
	return binding
}

func (s *CameraManagementService) canWriteViewpoints(ctx context.Context, target viewpointTarget) bool {
	return s.options.Repository != nil && target.binding.Revision != "" &&
		target.binding.Device.Identity != "" && target.binding.Device.Target != "" &&
		s.options.Policy.CanManage(ctx) && s.options.Viewer.canUpdateCredentials(ctx, target.id)
}

func (s *CameraManagementService) SaveViewpoint(ctx context.Context, camera cs.CameraID, request api.SaveViewpointRequest) (api.ViewpointChange, error) {
	if !api.ValidViewpointName(request.Name) {
		return api.ViewpointChange{}, invalid()
	}
	if request.ViewpointID != "" && !savedViewpointID(request.ViewpointID) {
		return api.ViewpointChange{}, denied()
	}
	return s.writeViewpoint(ctx, camera, request.ViewpointMutation, request.Name, request.ViewpointID, false)
}

func (s *CameraManagementService) RemoveViewpoint(ctx context.Context, camera cs.CameraID, ref string, request api.ViewpointMutation) (api.ViewpointChange, error) {
	if !savedViewpointID(ref) {
		return api.ViewpointChange{}, denied()
	}
	return s.writeViewpoint(ctx, camera, request, "", ref, false)
}

// ResolveViewpoint only reads the target. It is also safe after a host
// restart when the original SetPreset or RemovePreset response was lost.
func (s *CameraManagementService) ResolveViewpoint(ctx context.Context, camera cs.CameraID, operation api.Mutation) (api.ViewpointChange, error) {
	return s.writeViewpoint(ctx, camera, api.ViewpointMutation{ViewpointAction: api.ViewpointAction{Mutation: operation}}, "", "", true)
}

func (s *CameraManagementService) writeViewpoint(ctx context.Context, camera cs.CameraID, request api.ViewpointMutation, name, ref string, resolve bool) (api.ViewpointChange, error) {
	if err := request.Mutation.Validate(); err != nil {
		return api.ViewpointChange{}, err
	}
	target, err := s.viewpointTarget(ctx, camera)
	if err != nil {
		return api.ViewpointChange{}, err
	}
	if !s.canWriteViewpoints(ctx, target) {
		return api.ViewpointChange{}, denied()
	}
	fingerprint := viewpointHash(struct {
		Name, Ref string
		Request   api.ViewpointMutation
	}{name, ref, request})
	old, err := s.lookupViewpointWrite(ctx, target, request, fingerprint, resolve)
	if err != nil {
		return api.ViewpointChange{}, err
	}
	if old != nil && old.Done {
		return viewpointResult(*old)
	}

	var result api.ViewpointChange
	err = target.run(ctx, s.options.Viewer, func(ctx context.Context) (config.MovementDevice, error) {
		// A concurrent retry may have settled while this caller was acquiring
		// the device slot. Resume from the latest receipt and acknowledgement.
		old, err := s.lookupViewpointWrite(ctx, target, request, fingerprint, resolve)
		if err != nil {
			return config.MovementDevice{}, err
		}
		if old != nil && old.Done {
			result, err = viewpointResult(*old)
			return config.MovementDevice{}, err
		}
		inventory, err := target.inventory(ctx)
		if err != nil {
			return inventory.Device, safeError(err)
		}
		if old != nil {
			result, err = s.finishViewpoint(ctx, target, *old, inventory)
		} else if name != "" && ref != "" {
			result, err = s.renameManagedViewpoint(ctx, target, request, fingerprint, name, ref, inventory)
		} else {
			var change viewpointWrite
			err = s.withControlState(ctx, true, func() error {
				stored := s.viewpointsFor(camera)
				prepared, err := s.prepareViewpointWrite(ctx, target, request.Mutation, fingerprint, name, ref, inventory, stored)
				change = prepared
				return err
			})
			if err == nil {
				result, err = s.dispatchViewpointWrite(ctx, target, change, inventory.Device)
			}
		}
		return inventory.Device, err
	})
	return result, err
}

// A rename changes the managed label and its receipt in one durable write.
// The camera's preset token and name stay stable for recalls and patrols.
func (s *CameraManagementService) renameManagedViewpoint(ctx context.Context, target viewpointTarget, request api.ViewpointMutation, fingerprint, name, ref string, inventory config.PresetInventory) (api.ViewpointChange, error) {
	var change viewpointWrite
	scope := viewpointScope(inventory.Device)
	err := s.withControlState(ctx, true, func() error {
		return s.storeViewpoints(ctx, target.id, func(state *managedViewpoints) error {
			if err := s.checkNewViewpointWrite(target, state, request, false); err != nil {
				return err
			}
			if state.pending(scope) != nil {
				return api.ManagementFailure(api.CodeOperationInProgress)
			}
			index := slices.IndexFunc(state.Items, func(item savedViewpoint) bool { return item.Scope == scope && item.ID == ref })
			if index < 0 || !slices.Contains(inventory.Presets, state.Items[index].Remote) {
				return cs.NewError(cs.CodeNotFound, nil)
			}
			item := state.Items[index]
			item.Name = name
			change = viewpointWrite{Operation: request.Mutation, Fingerprint: fingerprint,
				BindingRevision: target.binding.Revision, Endpoint: target.binding.Connection.Endpoint,
				Item: item, Revision: state.Revision + 1, Done: true}
			if !state.add(change) {
				return cs.NewError(cs.CodeCapacityExceeded, nil)
			}
			state.Items[index] = item
			return nil
		})
	})
	if err != nil {
		return api.ViewpointChange{}, err
	}
	return viewpointResult(change)
}

func (s *CameraManagementService) lookupViewpointWrite(ctx context.Context, target viewpointTarget, request api.ViewpointMutation, fingerprint string, resolve bool) (*viewpointWrite, error) {
	var old *viewpointWrite
	err := s.withControlState(ctx, true, func() error {
		current, err := s.viewpointTarget(ctx, target.id)
		if err != nil {
			return err
		}
		if current.key != target.key || current.binding.Revision != target.binding.Revision {
			return api.ManagementFailure(api.CodeCatalogConflict)
		}
		if !s.canWriteViewpoints(ctx, current) {
			return denied()
		}
		stored := s.viewpointsFor(target.id)
		old = stored.write(request.Mutation)
		if old == nil {
			return s.checkNewViewpointWrite(target, stored, request, resolve)
		}
		if !resolve && old.Fingerprint != fingerprint {
			return api.ManagementFailure(api.CodeOperationConflict)
		}
		return nil
	})
	return old, err
}

func (s *CameraManagementService) checkNewViewpointWrite(target viewpointTarget, stored *managedViewpoints, request api.ViewpointMutation, resolve bool) error {
	if resolve {
		return cs.NewError(cs.CodeNotFound, nil)
	}
	if request.RuntimeEpoch != s.epoch || request.CatalogRevision != target.revision {
		return api.ManagementFailure(api.CodeCatalogConflict)
	}
	var revision uint64
	if stored != nil {
		revision = stored.Revision
	}
	if request.ExpectedRevision != revision {
		return api.ManagementFailure(api.CodeRevisionConflict)
	}
	return nil
}

// prepareViewpointWrite runs with both the device slot and the state gate held.
func (s *CameraManagementService) prepareViewpointWrite(ctx context.Context, target viewpointTarget, operation api.Mutation, fingerprint, name, ref string, inventory config.PresetInventory, stored *managedViewpoints) (viewpointWrite, error) {
	scope := viewpointScope(inventory.Device)
	for _, record := range s.durable.Cameras {
		if record.Viewpoints.pending(scope) != nil {
			return viewpointWrite{}, api.ManagementFailure(api.CodeOperationInProgress)
		}
	}
	change := viewpointWrite{Operation: operation, Fingerprint: fingerprint, BindingRevision: target.binding.Revision, Endpoint: target.binding.Connection.Endpoint, Remove: ref != "", Revision: 1}
	if stored != nil {
		change.Revision = stored.Revision + 1
	}
	if change.Remove {
		if stored == nil {
			return viewpointWrite{}, denied()
		}
		i := slices.IndexFunc(stored.Items, func(p savedViewpoint) bool { return p.Scope == scope && p.ID == ref })
		if i == -1 {
			return viewpointWrite{}, denied()
		}
		change.Item = stored.Items[i]
		if !slices.Contains(inventory.Presets, change.Item.Remote) {
			return viewpointWrite{}, cs.NewError(cs.CodeNotFound, nil)
		}
	} else {
		if len(inventory.Presets) >= inventory.Capacity || (stored != nil && len(stored.Items) == maxViewpointHistory) {
			return viewpointWrite{}, cs.NewError(cs.CodeCapacityExceeded, nil)
		}
		id := randomManagementID()
		if !savedViewpointID(id) {
			return viewpointWrite{}, storageFailure()
		}
		change.Item = savedViewpoint{ID: id, Name: name, Scope: scope, Remote: config.DevicePreset{Name: markerFor(id)}}
		for _, remote := range inventory.Presets {
			change.Before = append(change.Before, remote.Token)
			if remote.Name == change.Item.Remote.Name {
				return viewpointWrite{}, cs.NewError(cs.CodeConflict, nil)
			}
		}
	}
	if err := s.storeViewpoints(ctx, target.id, func(next *managedViewpoints) error {
		if !next.add(change) {
			return cs.NewError(cs.CodeCapacityExceeded, nil)
		}
		return nil
	}); err != nil {
		return viewpointWrite{}, err
	}
	return change, nil
}

func (s *CameraManagementService) dispatchViewpointWrite(ctx context.Context, target viewpointTarget, change viewpointWrite, device config.MovementDevice) (api.ViewpointChange, error) {
	binding := target.boundTo(device)
	var err error
	if ctx.Err() != nil || s.stopped.Load() {
		change.Recovery = api.CodeViewpointNotApplied
	} else if change.Remove {
		err = target.adapter.RemovePreset(ctx, binding, change.Item.Remote)
	} else {
		change.Acknowledged, err = target.adapter.CreatePreset(ctx, binding, change.Item.Remote.Name)
	}
	recovery, cancel := context.WithTimeout(context.WithoutCancel(ctx), 4*time.Second)
	defer cancel()
	if err != nil && change.Acknowledged == "" && definitePresetRefusal(cs.DescribeError(err).Code) {
		change.Refusal = cs.DescribeError(err).Code
	}
	if change.Recovery != "" || change.Refusal != "" {
		return s.completeViewpointWrite(recovery, target.id, change)
	}
	if change.Acknowledged != "" {
		if err := s.commitViewpointWrite(recovery, target.id, change); err != nil {
			return api.ViewpointChange{}, unknownSave()
		}
	}
	target.binding = binding
	observed, err := target.inventory(recovery)
	if err != nil {
		return api.ViewpointChange{}, unknownSave()
	}
	return s.finishViewpoint(recovery, target, change, observed)
}

func (s *CameraManagementService) finishViewpoint(ctx context.Context, target viewpointTarget, change viewpointWrite, observed config.PresetInventory) (api.ViewpointChange, error) {
	// The original endpoint and binding revision record where dispatch ran.
	// Read-only recovery can follow a reverified connection to the same scope.
	if change.Item.Scope != viewpointScope(observed.Device) {
		return api.ViewpointChange{}, api.ManagementFailure(api.CodeRevisionConflict)
	}
	preset, unique := correlatedPreset(observed.Presets, change.Item.Remote.Name)
	switch {
	case !unique:
		change.Recovery = api.CodeViewpointUnverified
	case change.Remove:
		switch {
		case preset == change.Item.Remote:
			change.Recovery = api.CodeViewpointNotApplied
		case preset.Token != "" || slices.ContainsFunc(observed.Presets, func(p config.DevicePreset) bool {
			return p.Token == change.Item.Remote.Token
		}):
			change.Recovery = api.CodeViewpointUnverified
		}
	case preset.Token == "" && change.Acknowledged == "":
		change.Recovery = api.CodeViewpointNotApplied
	case preset.Token != "" && preset.Token == change.Acknowledged && !slices.Contains(change.Before, preset.Token):
		change.Item.Remote = preset
	default:
		// A missing acknowledgement may conceal a contradictory reply whose
		// commit failed. A marker alone cannot confer management authority.
		change.Recovery = api.CodeViewpointUnverified
	}
	return s.completeViewpointWrite(ctx, target.id, change)
}

func (s *CameraManagementService) completeViewpointWrite(ctx context.Context, id cs.CameraID, change viewpointWrite) (api.ViewpointChange, error) {
	change.Done = true
	if err := s.commitViewpointWrite(ctx, id, change); err != nil {
		return api.ViewpointChange{}, unknownSave()
	}
	return viewpointResult(change)
}

func correlatedPreset(presets []config.DevicePreset, marker string) (config.DevicePreset, bool) {
	var found config.DevicePreset
	for _, preset := range presets {
		if preset.Name == marker {
			if found.Token != "" {
				return config.DevicePreset{}, false
			}
			found = preset
		}
	}
	return found, true
}

func viewpointResult(change viewpointWrite) (api.ViewpointChange, error) {
	if change.Recovery != "" {
		return api.ViewpointChange{}, api.ManagementFailure(change.Recovery)
	}
	if change.Refusal != "" {
		return api.ViewpointChange{}, cs.NewError(change.Refusal, nil)
	}
	return api.ViewpointChange{Viewpoint: change.Item.view(), Removed: change.Remove, Revision: change.Revision}, nil
}

func definitePresetRefusal(code cs.ErrorCode) bool {
	switch code {
	case cs.CodeAuthenticationFailed, cs.CodeCapacityExceeded, cs.CodeUnsupported, cs.CodeConflict:
		return true
	default:
		return false
	}
}

func (s *CameraManagementService) commitViewpointWrite(ctx context.Context, id cs.CameraID, change viewpointWrite) error {
	return s.withControlState(ctx, true, func() error {
		return s.storeViewpoints(ctx, id, func(next *managedViewpoints) error {
			old := next.write(change.Operation)
			if old == nil || old.Done {
				return storageFailure()
			}
			*old = change
			if change.Done && change.Refusal == "" && change.Recovery == "" {
				if change.Remove {
					next.Items = slices.DeleteFunc(next.Items, func(item savedViewpoint) bool { return item.ID == change.Item.ID })
				} else {
					next.Items = append(next.Items, change.Item)
				}
			}
			return nil
		})
	})
}

func (s *CameraManagementService) storeViewpoints(ctx context.Context, id cs.CameraID, update func(*managedViewpoints) error) error {
	next := copyManagedCatalog(s.durable)
	i := slices.IndexFunc(next.Cameras, func(record ManagedRecord) bool { return record.ID == id })
	if i == -1 {
		next.Destroy()
		return denied()
	}
	record := &next.Cameras[i]
	if record.Viewpoints == nil {
		record.Viewpoints = &managedViewpoints{}
	}
	if err := update(record.Viewpoints); err != nil {
		next.Destroy()
		return err
	}
	if !record.Viewpoints.valid() {
		next.Destroy()
		return storageFailure()
	}
	next.Schema = 2
	return s.commitPrepared(ctx, &pendingCameraSave{catalog: next, metadataOnly: true})
}
