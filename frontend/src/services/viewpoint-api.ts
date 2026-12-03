import type { Mutation, SaveViewpointRequest, Viewpoint, ViewpointAction, ViewpointChange, ViewpointList, ViewpointMutation } from "./contracts";
import { ManagementFailure, type ManagementClient } from "./management-api";

const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const string = (value: unknown): value is string => typeof value === "string";
const number = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const id = (value: unknown): value is string => string(value) && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(value);
const revision = (value: unknown) => object(value) && id(value.runtime_epoch) && number(value.generation) && value.generation > 0;
function invalid(): never { throw new ManagementFailure(); }

function viewpoint(value: unknown): Viewpoint {
  if (!object(value) || !id(value.id) || !string(value.name) || !value.name || typeof value.managed !== "boolean") return invalid();
  return { id: value.id, name: value.name, managed: value.managed };
}
function viewpointChange(value: unknown): ViewpointChange {
  if (!object(value) || !number(value.revision) || value.revision < 1 ||
      (value.removed !== undefined && typeof value.removed !== "boolean")) return invalid();
  return { viewpoint: viewpoint(value.viewpoint), revision: value.revision, ...(value.removed ? { removed: true } : {}) };
}
export function viewpointOperation(value: unknown): Mutation | undefined {
  if (!object(value) || !id(value.runtime_epoch) || !string(value.operation_key) || !/^[0-9a-f]{32}$/.test(value.operation_key)) return;
  return { operation_key: value.operation_key, runtime_epoch: value.runtime_epoch };
}
function viewpointList(value: unknown): ViewpointList {
  if (!object(value) || !revision(value.catalog_revision) || !number(value.revision) ||
      !number(value.capacity) || value.capacity < 1 || typeof value.can_manage !== "boolean" ||
      !Array.isArray(value.viewpoints) || value.viewpoints.length > value.capacity) return invalid();
  const items = value.viewpoints.map(viewpoint);
  if (new Set(items.map(item => item.id)).size !== items.length) return invalid();
  const pending = viewpointOperation(value.pending);
  if (value.pending !== undefined && (!pending || !value.can_manage)) return invalid();
  return {
    viewpoints: items, catalog_revision: value.catalog_revision as ViewpointList["catalog_revision"],
    revision: value.revision, capacity: value.capacity, can_manage: value.can_manage, ...(pending ? { pending } : {}),
  };
}
export class ViewpointClient {
  #lists = new Map<string, Promise<ViewpointList>>();
  constructor(readonly transport: ManagementClient) {}
  viewpoints(camera: string, fresh = false) {
    const pending = this.#lists.get(camera);
    if (pending && !fresh) return pending;
    const request = this.transport.requestControl(camera, "/viewpoints").then(viewpointList).finally(() => {
      if (this.#lists.get(camera) === request) this.#lists.delete(camera);
    });
    this.#lists.set(camera, request);
    return request;
  }
  async recallViewpoint(camera: string, item: string, request: ViewpointAction) {
    return viewpoint(await this.transport.requestControl(camera, `/viewpoints/${encodeURIComponent(item)}/recall`, "POST", request));
  }
  async saveViewpoint(camera: string, request: SaveViewpointRequest) {
    return viewpointChange(await this.transport.requestControl(camera, "/viewpoints", "POST", request));
  }
  async removeViewpoint(camera: string, item: string, request: ViewpointMutation) {
    return viewpointChange(await this.transport.requestControl(camera, `/viewpoints/${encodeURIComponent(item)}`, "DELETE", request));
  }
  async resolveViewpoint(camera: string, request: Mutation) {
    return viewpointChange(await this.transport.requestControl(camera, "/viewpoint-operations/resolve", "POST", request));
  }
}

const clients = new WeakMap<ManagementClient, ViewpointClient>();
export function viewpointsFor(transport: ManagementClient) {
  let client = clients.get(transport);
  if (!client) {
    client = new ViewpointClient(transport);
    clients.set(transport, client);
  }
  return client;
}
