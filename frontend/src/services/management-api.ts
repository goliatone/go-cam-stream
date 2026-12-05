import type { CameraSummaryList, CameraChange, CameraSettings, Capabilities, CompleteTestRequest, CreateDraftRequest, CreateTestRequest, CredentialDraftRequest, DraftReview, ManagementErrorCode, Mutation, OperationKind, OperationResult, PatchDraftRequest, ReconnectResponse, RemoveCameraRequest, RenameCameraRequest, SaveCameraRequest, SaveCameraResponse, StopViewersRequest, StreamRef, TestResult } from "./contracts";
import { CSRF_HEADER, CSRF_PATH } from "./contracts";
import { errorCopy } from "./copy";
import { managementCopy } from "./management-copy";
import { patrolReasons } from "./patrol-copy";
import type { CreateMovementDraftRequest, MovementDraft, MovementDraftAction, MovementSettings, SaveMovementDraftRequest, TestMovementDraftRequest } from "./contracts";

export class ManagementFailure extends Error {
  constructor(readonly code: ManagementErrorCode = "server_unavailable", readonly cameraID?: string) { super(code); }
}
export const managementCode = (reason: unknown): ManagementErrorCode => reason instanceof ManagementFailure ? reason.code : "server_unavailable";
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const own = (table: object, key: string) => Object.prototype.hasOwnProperty.call(table, key);
const string = (value: unknown): value is string => typeof value === "string";
const number = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
export const duplicateCameraID = (code: unknown, id: unknown) =>
  code === "duplicate_camera" && string(id) && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(id) ? id : undefined;
function invalid(): never { throw new ManagementFailure(); }
const revision = (value: unknown) => object(value) && string(value.runtime_epoch) && number(value.generation);
function change(value: unknown): CameraChange {
  if (!object(value) || !string(value.camera_id) || !revision(value.catalog_revision)) return invalid();
  return value as unknown as CameraChange;
}
function capabilities(value: unknown): Capabilities {
  if (!object(value) || typeof value.can_manage_cameras !== "boolean" || !string(value.recovery_scope) || !string(value.runtime_epoch)) return invalid();
  return {can_manage_cameras:value.can_manage_cameras,recovery_scope:value.recovery_scope,runtime_epoch:value.runtime_epoch};
}
function draft(value: unknown): DraftReview {
  if (!object(value) || !string(value.id) || !string(value.candidate_id) || !number(value.revision) || !string(value.runtime_epoch) || !string(value.expires_at) || !string(value.name) || !string(value.endpoint) || !["anonymous","credentials"].includes(String(value.authentication)) || typeof value.credentials_present !== "boolean" || !Array.isArray(value.warnings) || !string(value.state)) return invalid();
  return value as unknown as DraftReview;
}
function test(value: unknown): TestResult {
  if (!object(value) || !string(value.id) || !string(value.attempt_key) || !number(value.draft_revision) || !string(value.stage) || !string(value.cleanup) || !string(value.expires_at) || typeof value.source_media_observed !== "boolean") return invalid();
  if (value.answer !== undefined && (!object(value.answer) || value.answer.type !== "answer" || !string(value.answer.sdp))) return invalid();
  return value as unknown as TestResult;
}
function operation(value: unknown): OperationResult {
  if (!object(value) || !string(value.operation_key) || !string(value.kind) || !string(value.state) || !string(value.runtime_epoch)) return invalid();
  return value as unknown as OperationResult;
}
function movementDraft(value: unknown): MovementDraft {
  if (!object(value) || !string(value.id) || !string(value.camera_id) || !number(value.revision) ||
      typeof value.checked !== "boolean" || typeof value.tested !== "boolean") return invalid();
  return value as unknown as MovementDraft;
}
export interface ManagementAPI {
  capabilities(): Promise<Capabilities>;
  draft(id: string): Promise<DraftReview>;
  operation(key: string, epoch: string, candidate?: string, kind?: OperationKind, draft?: string): Promise<OperationResult>;
  create(request: CreateDraftRequest): Promise<DraftReview>;
  credentialDraft(request: CredentialDraftRequest): Promise<DraftReview>;
  import(request: Mutation, yaml: File, env?: File): Promise<DraftReview>;
  patch(id: string, request: PatchDraftRequest): Promise<DraftReview>;
  cancel(id: string, request: Mutation): Promise<DraftReview>;
  test(id: string, request: CreateTestRequest): Promise<TestResult>;
  testStatus(id: string, test: string): Promise<TestResult>;
  complete(id: string, test: string, request: CompleteTestRequest): Promise<TestResult>;
  cancelTest(id: string, test: string, request: Mutation): Promise<TestResult>;
  save(request: SaveCameraRequest): Promise<SaveCameraResponse>;
  reconnect(ref: StreamRef, request: Mutation): Promise<ReconnectResponse>;
  /** A saved camera's name and address, for the manager who added it. */
  settings(cameraID: string): Promise<CameraSettings>;
  rename(cameraID: string, request: RenameCameraRequest): Promise<CameraChange>;
  remove(cameraID: string, request: RemoveCameraRequest): Promise<CameraChange>;
  /** Ends every session on a settings draft's camera until the change is resolved. */
  stopViewers(draftID: string, request: StopViewersRequest): Promise<DraftReview>;
}
export class ManagementClient implements ManagementAPI {
  #token: string | undefined;
  constructor(readonly fetcher: typeof fetch = (...args) => fetch(...args)) {}
  async #request(path: string, method = "GET", body?: unknown, signal?: AbortSignal, cleanup = false): Promise<unknown> {
    const abort = new AbortController();
    const cancel = () => abort.abort();
    if (signal?.aborted) cancel();
    else signal?.addEventListener("abort", cancel, { once: true });
    const timer = setTimeout(() => abort.abort(), 30000);
    try {
      const headers: Record<string,string> = {};
      if (method !== "GET") {
        if (!this.#token) {
          const token = await this.#request(CSRF_PATH);
          if (!object(token) || token.header_name !== CSRF_HEADER || !string(token.token) || !token.token || token.token.length > 8192) return invalid();
          this.#token = token.token;
        }
        headers[CSRF_HEADER] = this.#token;
      }
      const multipart = body instanceof FormData;
      if (body !== undefined && !multipart) headers["Content-Type"] = "application/json";
      const result = await this.fetcher(path, {method,headers,credentials:"same-origin",redirect:"error",cache:"no-store",signal:abort.signal,keepalive:cleanup,...(body === undefined ? {} : {body:multipart ? body : JSON.stringify(body)})});
      if (cleanup && result.status === 204) return;
      const value: unknown = await result.json();
      if (!result.ok) {
        const error = object(value) && object(value.error) ? value.error : undefined;
        const code = string(error?.code) ? error.code : "server_unavailable";
        if (code === "csrf_invalid") this.#token = undefined;
        throw new ManagementFailure(own(errorCopy,code) || own(managementCopy,code) || code === "operation_conflict" ? code as ManagementErrorCode : "server_unavailable", duplicateCameraID(code, error?.camera_id));
      }
      if (cleanup || result.status !== 200) return invalid();
      return value;
    } catch (error) { if (error instanceof ManagementFailure) throw error; throw new ManagementFailure(); }
    finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
    }
  }
  async cameraSummaries(signal: AbortSignal): Promise<CameraSummaryList> {
    const value = await this.#request("/api/camera-summaries", "GET", undefined, signal);
    if (!object(value) || !revision(value.catalog_revision) || !Array.isArray(value.cameras)) return invalid();
    for (const item of value.cameras) {
      if (!object(item) || !string(item.camera_id) || !number(item.viewers) ||
        !["rtsp", "tapo_c260", "camstream_mac", "configuration"].includes(String(item.source)) ||
        !["requester", "other", "configuration"].includes(String(item.added_by)) ||
        !Array.isArray(item.attention) || !item.attention.every(string) ||
        item.viewpoints !== null && (!object(item.viewpoints) || !number(item.viewpoints.saved) ||
          item.viewpoints.limit !== null && !number(item.viewpoints.limit))) return invalid();
      const patrol = item.patrol;
      if (patrol != null && (!object(patrol) || typeof patrol.enabled !== "boolean" || typeof patrol.active !== "boolean" ||
        patrol.next_run !== undefined && (!string(patrol.next_run) || !patrol.enabled || !Number.isFinite(Date.parse(patrol.next_run))) ||
        patrol.reason !== undefined && (!string(patrol.reason) || !own(patrolReasons, patrol.reason)))) return invalid();
    }
    return value as unknown as CameraSummaryList;
  }
  #draft(id: string) { return `/api/camera-drafts/${encodeURIComponent(id)}`; }
  #camera(id: string) { return `/api/cameras/${encodeURIComponent(id)}`; }
  requestControl(camera: string, path: "/viewpoints" | `/viewpoints/${string}` | "/viewpoint-operations/resolve" | "/patrol" | "/patrol/run" | "/patrol/stop" | "/clips" | `/streams/${string}/clip-captures` | `/clip-captures/${string}` | `/settings/speaker${string}` | `/talk-sessions${string}`, method?: "GET" | "POST" | "PUT" | "DELETE", body?: unknown, signal?: AbortSignal, cleanup?: boolean) {
    return this.#request(this.#camera(camera) + path, method, body, signal, cleanup);
  }
  deviceRecordings(camera: string, query: URLSearchParams, signal: AbortSignal) {
    return this.#request(`${this.#camera(camera)}/device-recordings?${query}`, "GET", undefined, signal);
  }
  #movement(camera: string, draft?: string) {
    const path = this.#camera(camera) + "/settings/movement";
    return draft === undefined ? path : path + "/drafts/" + encodeURIComponent(draft);
  }
  async movementSettings(camera: string) {
    const value = await this.#request(this.#movement(camera));
    if (!object(value) || !revision(value.catalog_revision) || !string(value.state) ||
        typeof value.read_only !== "boolean" || typeof value.can_reuse_sign_in !== "boolean" ||
        typeof value.enabled !== "boolean" || typeof value.invert_pan !== "boolean") return invalid();
    return value as unknown as MovementSettings;
  }
  async createMovement(camera: string, request: CreateMovementDraftRequest) {
    return movementDraft(await this.#request(this.#movement(camera) + "/drafts", "POST", request));
  }
  async checkMovement(camera: string, draft: string, request: MovementDraftAction) {
    return movementDraft(await this.#request(this.#movement(camera, draft) + "/check", "POST", request));
  }
  async testMovement(camera: string, draft: string, request: TestMovementDraftRequest) {
    return movementDraft(await this.#request(this.#movement(camera, draft) + "/test-move", "POST", request));
  }
  async saveMovement(camera: string, draft: string, request: SaveMovementDraftRequest) {
    return change(await this.#request(this.#movement(camera, draft) + "/save", "POST", request));
  }
  async cancelMovement(camera: string, draft: string, request: Mutation) {
    await this.#request(this.#movement(camera, draft), "DELETE", request);
  }
  async capabilities() { return capabilities(await this.#request("/api/capabilities")); }
  async draft(id: string) { return draft(await this.#request(this.#draft(id))); }
  async operation(key:string,epoch:string,candidate?:string,kind?:OperationKind,draft?:string) {
    const params = new URLSearchParams({runtime_epoch:epoch});
    if (candidate) params.set("candidate_id",candidate);
    if (draft) params.set("draft_id",draft);
    if (kind) params.set("kind",kind);
    return operation(await this.#request(`/api/camera-operations/${encodeURIComponent(key)}?${params}`));
  }
  async create(request:CreateDraftRequest) { return draft(await this.#request("/api/camera-drafts","POST",request)); }
  async credentialDraft(request: CredentialDraftRequest) {
    return draft(await this.#request("/api/camera-drafts/credentials", "POST", request));
  }
  async import(request:Mutation,yaml:File,env?:File) {
    if (yaml.size > 32768 || (env && env.size > 8192)) throw new ManagementFailure("import_invalid");
    const body=new FormData();body.set("operation_key",request.operation_key);body.set("runtime_epoch",request.runtime_epoch);body.set("yaml",yaml);if(env)body.set("env",env);
    return draft(await this.#request("/api/camera-drafts/import","POST",body));
  }
  async patch(id:string,request:PatchDraftRequest) { return draft(await this.#request(this.#draft(id),"PATCH",request)); }
  async cancel(id:string,request:Mutation) { return draft(await this.#request(this.#draft(id),"DELETE",request)); }
  async test(id:string,request:CreateTestRequest) { return test(await this.#request(this.#draft(id)+"/tests","POST",request)); }
  async testStatus(id:string,testID:string) { return test(await this.#request(this.#draft(id)+"/tests/"+encodeURIComponent(testID))); }
  async complete(id:string,testID:string,request:CompleteTestRequest) { return test(await this.#request(this.#draft(id)+"/tests/"+encodeURIComponent(testID)+"/complete","POST",request)); }
  async cancelTest(id:string,testID:string,request:Mutation) { return test(await this.#request(this.#draft(id)+"/tests/"+encodeURIComponent(testID),"DELETE",request)); }
  async save(request:SaveCameraRequest) {
    const value=await this.#request("/api/cameras","POST",request);
    if(!object(value)||!string(value.camera_id)||!revision(value.catalog_revision))return invalid();
    return value as unknown as SaveCameraResponse;
  }
  /** People watching any of a camera's streams, or undefined when any count is unknown. */
  async viewers(cameraID:string) {
    const value=await this.#request(this.#camera(cameraID)+"/status");
    const counts=object(value)&&Array.isArray(value.streams)?value.streams.map(item=>object(item)?item.viewers:undefined):[];
    return counts.length&&counts.every(number)?(counts as number[]).reduce((sum,n)=>sum+n,0):undefined;
  }
  async reconnect(ref:StreamRef,request:Mutation) {
    const value=await this.#request(this.#camera(ref.camera_id)+`/streams/${encodeURIComponent(ref.stream_id)}/recovery`,"POST",request);
    if(!object(value)||!Array.isArray(value.affected)||!Array.isArray(value.closed_sessions))return invalid();
    return value as unknown as ReconnectResponse;
  }
  async settings(cameraID:string) {
    const value=await this.#request(this.#camera(cameraID)+"/settings");
    if (!object(value) || !string(value.camera_id) || !string(value.name) || !revision(value.catalog_revision)) return invalid();
    if (value.configured_in_yaml === true) {
      if (!number(value.active_viewers)) return invalid();
    } else if (!string(value.endpoint) || !["anonymous","credentials"].includes(String(value.authentication))) return invalid();
    return value as unknown as CameraSettings;
  }
  async rename(cameraID:string,request:RenameCameraRequest) { return change(await this.#request(this.#camera(cameraID),"PATCH",request)); }
  async remove(cameraID:string,request:RemoveCameraRequest) { return change(await this.#request(this.#camera(cameraID),"DELETE",request)); }
  async stopViewers(id:string,request:StopViewersRequest) { return draft(await this.#request(this.#draft(id)+"/stop-viewers","POST",request)); }
}
