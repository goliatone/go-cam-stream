import type { ManagementView } from "./management-view";
import type { CameraChange, CameraSettings, Capabilities, CatalogRevision, Credentials, DraftInput, DraftReview, Mutation, OperationKind, OperationResult, SaveCameraResponse } from "./contracts";
import { duplicateCameraID, ManagementFailure, managementCode, type ManagementAPI } from "./management-api";
import { BrowserPreview, type Preview } from "./management-preview";
import { cameraMutation, runOperation, settleOperation } from "./operations";
import { operationKey, RecoveryStorage, type RecoveryRecord, type SetupPreset } from "./management-storage";

const delay = (ms:number) => new Promise<void>(resolve => setTimeout(resolve,ms));
export class ManagementController {
  view: ManagementView = {phase:"editing",storageReady:false};
  capabilities: Capabilities | undefined;
  #record: RecoveryRecord | undefined;
  #previous: RecoveryRecord | undefined;
  #rejected: boolean = false;
  #preview: Preview | undefined;
  #generation = 0;
  #disposed = false;
  #mutating = false;
  #connection: { camera: string; token: Mutation } | undefined;
  constructor(readonly api:ManagementAPI, readonly storage:RecoveryStorage,
    readonly changed:()=>void, readonly refresh:(minimum?:CatalogRevision)=>Promise<CatalogRevision>,
    readonly previewFactory:(video:HTMLVideoElement)=>Preview=video=>new BrowserPreview(video)) {}
  #show(change:Partial<ManagementView>) { this.view={...this.view,...change};if(!this.#disposed)this.changed(); }
  #remember(record:RecoveryRecord) { this.storage.write(record);this.#record=record; }
  async init() {
    try {
      this.capabilities=await this.api.capabilities();this.storage.check();
      this.#show({storageReady:true});this.#record=this.storage.read(this.capabilities);
      if(this.#record)await this.recover();
    } catch(error){this.#error(error)}
    this.changed();
  }
  #error(error:unknown) {
    const code=managementCode(error);
    if(code==="access_denied") {
      try{this.storage.clear()}catch{}
      this.#record=undefined;
      if(this.capabilities && !this.view.credentialTarget && !this.view.draft?.credential_update) {
        this.capabilities={...this.capabilities,can_manage_cameras:false};
      }
    }
    this.#show({error:code,duplicateCamera: error instanceof ManagementFailure ? duplicateCameraID(code,error.cameraID) : undefined,
      busy:false,...(code==="recovery_storage_unavailable"?{storageReady:false}:{}),...(code==="access_denied"?{unresolved:false,setupPreset:undefined}:{})});
  }
  #begin(kind:OperationKind,extra:Partial<RecoveryRecord>={}):Mutation {
    if(!this.capabilities?.can_manage_cameras)throw new ManagementFailure("access_denied");
    if(!this.view.storageReady)throw new ManagementFailure("recovery_storage_unavailable");
    if(this.view.unresolved||this.#mutating)throw new ManagementFailure("operation_in_progress");
    const d=this.view.draft;
    const record:RecoveryRecord={scope:this.capabilities.recovery_scope,epoch:this.capabilities.runtime_epoch,key:operationKey(),kind,expires:Date.now()+20*60*1000,
      ...(d?{draft:d.id,candidate:d.candidate_id,revision:d.revision,setupPreset:this.#record?.setupPreset}:{}),
      ...(d?.credential_update?{credentialUpdate:true}:{}),...extra};
    const previous=this.#record;
    this.#remember(record);this.#previous=previous;this.#rejected=false;this.#mutating=true;
    this.#show({setupPreset:record.setupPreset,busy:true,unresolved:true,error:undefined,duplicateCamera:undefined,canAbandon:false,canRetrySave:false,change:undefined});
    return {operation_key:record.key,runtime_epoch:record.epoch};
  }
  #rememberDraft(draft:DraftReview) {
    if(this.#record) {
      this.#remember({...this.#record,draft:draft.id,candidate:draft.candidate_id,revision:draft.revision,
        expires:Date.parse(draft.expires_at)+5*60*1000,...(draft.credential_update?{credentialUpdate:true}:{})});
    }
    this.#show({draft,test:draft.test,phase:draft.state==="canceled"?"canceled":"review",busy:false,unresolved:false,error:undefined,duplicateCamera:undefined});
  }
  async #failed(error:unknown) {
    this.#mutating=false;this.#rejected=["csrf_invalid","invalid_argument","import_invalid"].includes(managementCode(error));this.#error(error);
    // Every lost/error reply resolves by reading the original key, never POSTing again.
    if(this.#record&&this.view.storageReady&&managementCode(error)!=="access_denied")await this.recover(true);
  }
  async submit(input:DraftInput, setupPreset?:SetupPreset) {
    if(this.view.busy||this.view.unresolved||this.#mutating)return;
    try {
      const d=this.view.draft,m=this.#begin(d?"patch":"create",{setupPreset});
      const result=d?await this.api.patch(d.id,{...m,...input,expected_revision:d.revision}):await this.api.create({...m,...input,...(setupPreset === "tapo-c260" ? { source: "tapo_c260" as const } : {})});
      this.#rememberDraft(result);
    } catch(error){await this.#failed(error)} finally{this.#mutating=false}
  }
  // One recovery record covers one change, so an open settings draft is
  // canceled before a rename, a removal or a draft for another address. The
  // drawer stays on the same camera.
  async #clear() {
    const d=this.view.draft,target=this.view.credentialTarget??(d?.credential_update?{id:d.candidate_id,name:d.name}:undefined);
    if(d&&!this.view.saved&&this.view.phase!=="canceled"&&!await this.cancel())return false;
    this.reset();this.#show({credentialTarget:target});return true;
  }
  async openCredentials(target: NonNullable<ManagementView["credentialTarget"]>) {
    if (this.view.busy || this.view.unresolved || this.#mutating || !await this.#clear()) return;
    this.#show({ phase: "editing", credentialTarget: target, settings: undefined, change: undefined, error: undefined, duplicateCamera: undefined });
  }
  /** Reads a saved camera's name and address. Without them the drawer offers no edits. */
  async loadSettings(cameraID:string) {
    try{
      const settings=await this.api.settings(cameraID),d=this.view.draft;
      // A late reply for a camera the drawer no longer shows is dropped.
      if((this.view.credentialTarget?.id??(d?.credential_update?d.candidate_id:undefined))===cameraID)this.#show({settings});
    }catch{}
  }
  /** `endpoint` is a new address, or empty to keep the saved one. */
  async submitCredentials(credentials: Credentials, endpoint = "") {
    if (this.view.busy || this.view.unresolved || this.#mutating) return;
    let draft = this.view.draft?.credential_update ? this.view.draft : undefined;
    const cameraID = draft?.candidate_id ?? this.view.credentialTarget?.id;
    if (!cameraID) return;
    // A draft keeps the address it was made for; another address needs a new one.
    if (draft && draft.endpoint !== endpoint) {
      if (!await this.#clear()) return;
      draft = undefined;
    }
    try {
      const mutation = this.#begin(draft ? "patch" : "create", {credentialUpdate:true});
      const address = endpoint ? {endpoint} : {};
      const result = draft
        ? await this.api.patch(draft.id, { ...mutation, expected_revision: draft.revision, credentials })
        : await this.api.credentialDraft({ ...mutation, camera_id: cameraID, credentials, ...address });
      this.#rememberDraft(result);
    } catch (error) {
      await this.#failed(error);
    } finally {
      this.#mutating = false;
    }
  }
  /**
   * An address or sign-in change checks and saves in one step: the new
   * details, when given, then the connection check, then the save. With stop,
   * everyone's playback ends first. Any failure stops there and stays on show;
   * a draft that already holds the change is checked again as is.
   */
  async checkAndSave(video:HTMLVideoElement,credentials?:Credentials,endpoint="",stop=false) {
    const d=this.view.draft?.credential_update?this.view.draft:undefined;
    const camera=d?.candidate_id??this.view.credentialTarget?.id, epoch=this.capabilities?.runtime_epoch;
    if(!camera||!epoch||this.view.unresolved||this.view.busy||this.#connection)return;
    const token=cameraMutation(epoch);
    this.#connection={camera,token};
    try {
      await runOperation(camera,token,async()=>{
        this.#show({error:undefined});
        if(credentials||!d||d.endpoint!==endpoint)await this.submitCredentials(credentials??{username:"",password:""},endpoint);
        if(stop&&!this.view.draft?.fenced&&!this.view.unresolved&&!this.view.error)await this.stopViewers();
        if(this.view.draft?.state==="ready"&&!this.view.unresolved&&!this.view.error)await this.test(video);
        if(this.view.draft?.state==="tested"&&!this.view.unresolved&&!this.view.error)await this.save();
        if(this.view.unresolved)throw new ManagementFailure(this.view.error??"save_outcome_unknown");
      },()=>Boolean(this.view.unresolved));
    }catch(error){this.#error(error)}
    finally{if(!this.view.unresolved)this.#connection=undefined}
  }
  /** Ends every session on the settings draft's camera; the draft then holds its fence. */
  async stopViewers() {
    const d=this.view.draft;
    if(!d?.credential_update||this.view.busy||this.view.unresolved||this.#mutating)return;
    try{const m=this.#begin("stop_viewers");this.#rememberDraft(await this.api.stopViewers(d.id,{...m,expected_revision:d.revision}))}
    catch(error){await this.#failed(error)}finally{this.#mutating=false}
  }
  rename(name:string) {
    return this.#change("rename",(m,s)=>this.api.rename(s.camera_id,{...m,name,catalog_revision:s.catalog_revision}));
  }
  /** With stop, the removal ends everyone's playback instead of waiting for it. */
  remove(stop=false) {
    return this.#change("remove",(m,s)=>this.api.remove(s.camera_id,{...m,catalog_revision:s.catalog_revision,...(stop?{stop_viewers:true}:{})}));
  }
  // A rename or removal names the catalog revision its settings were read at,
  // so a page that missed a newer change is refused and reads them again.
  async #change(kind:OperationKind,send:(m:Mutation,s:CameraSettings)=>Promise<CameraChange>) {
    const s=this.view.settings;
    if(!s||this.view.busy||this.view.unresolved||this.#mutating||!await this.#clear())return;
    try {
      await runOperation(s.camera_id, cameraMutation(s.catalog_revision.runtime_epoch), async mutation => {
        const original = this.#begin(kind,{key:mutation.operation_key,candidate:s.camera_id,credentialUpdate:true});
        try { await this.#changed(await send(original,s)); }
        catch (error) {
          await this.#failed(error);
          if (this.view.error === "catalog_revision_conflict") await this.loadSettings(s.camera_id);
          if (this.view.unresolved) throw error;
        }
      }, () => Boolean(this.view.unresolved));
    } catch (error) { this.#error(error); }
    finally { this.#mutating=false; }
  }
  async #changed(change:CameraChange) {
    try{this.storage.clear()}catch{}
    this.#record=undefined;
    this.#show({change,phase:"editing",busy:false,unresolved:false,error:undefined,canAbandon:false,canRetrySave:false});
    // Open pages, this one included, take the change from the camera list.
    try{await this.refresh(change.catalog_revision)}catch{}
    if(!change.removed)await this.loadSettings(change.camera_id);
  }
  async importFiles(yaml:File,env?:File) {
    if(this.view.busy||this.view.unresolved||this.#mutating)return;
    try{const m=this.#begin("import");this.#show({phase:"importing"});this.#rememberDraft(await this.api.import(m,yaml,env))}
    catch(error){await this.#failed(error)}finally{this.#mutating=false}
  }
  async save() {
    if(this.view.unresolved||this.view.busy||this.#mutating)return;
    const d=this.view.draft;if(!d)return;
    // Reserve the UI before the asynchronous rebase, without replacing its key.
    this.#show({busy:true,phase:"saving"});
    let catalog:CatalogRevision;
    try{catalog=await this.refresh()}catch(error){this.#error(error);this.#show({phase:"review"});return;}
    try {
      const m=this.#begin("save",{catalog});this.#show({phase:"saving"});
      const saved=await this.api.save({...m,draft_id:d.id,expected_revision:d.revision,catalog_revision:catalog});
      await this.#saved(saved);
    }catch(error){await this.#failed(error)}finally{this.#mutating=false}
  }
  async retrySave() {
    const r=this.#record;
    if(!this.view.canRetrySave||this.#mutating||!r?.draft||!r.catalog||!r.revision)return;
    this.#mutating=true;this.#show({busy:true,phase:"saving",canRetrySave:false});
    try{await this.#saved(await this.api.save({operation_key:r.key,runtime_epoch:r.epoch,draft_id:r.draft,expected_revision:r.revision,catalog_revision:r.catalog}))}
    catch(error){await this.#failed(error)}finally{this.#mutating=false;this.#settleConnection()}
  }
  #settleConnection() {
    if(this.#connection&&!this.view.unresolved) {
      settleOperation(this.#connection.camera,this.#connection.token);
      this.#connection=undefined;
    }
  }
  async #saved(saved:SaveCameraResponse) {
    this.#show({saved,phase:"saved",busy:false,unresolved:false,error:undefined,canRetrySave:false,canAbandon:false});
    const record=this.#record;
    if(saved.credentials_updated&&record&&!record.credentialUpdate) {
      try{this.#remember({...record,credentialUpdate:true})}catch(error){this.#error(error)}
    }
    // A list failure cannot undo a confirmed durable Save. Watch waits for its row.
    try{await this.refresh(saved.catalog_revision)}catch{this.#show({error:"server_unavailable"})}
  }
  async #lostDraft() {
    this.capabilities=await this.api.capabilities();this.storage.clear();this.#record=undefined;this.#show({draft:undefined,test:undefined,setupPreset:undefined,unresolved:false,phase:"editing"});
  }
  async recover(fromMutation=false) {
    if(this.#mutating||this.view.busy)return;
    const r=this.#record;if(!r)return;
    // A rename or removal names its camera and no draft; the drawer shows it.
    this.#show({phase:"recovering",setupPreset:r.setupPreset,busy:true,unresolved:true,canAbandon:false,canRetrySave:false,checkingSave:r.kind==="save",
      credentialTarget:this.view.credentialTarget??(r.candidate&&!r.draft?{id:r.candidate}:undefined)});
    try {
      const until=Date.now()+20000;
      let op:OperationResult;
      for(;;){
        op=await this.api.operation(r.key,r.epoch,r.candidate,r.kind,r.kind==="save"?r.draft:undefined);
        if(op.state!=="processing"&&op.state!=="outcome_unknown")break;
        if(Date.now()>=until){this.#show({busy:false,error:op.error?.code??"operation_in_progress"});return;}
        await delay(500);if(this.#disposed)return;
      }
      if(op.state==="succeeded"&&op.saved){await this.#saved(op.saved);return;}
      if(op.state==="succeeded"&&op.change){await this.#changed(op.change);return;}
      if(op.state==="succeeded"&&op.draft_id) {
        const d=await this.api.draft(op.draft_id);this.#rememberDraft(d);
        if(d.state==="testing"||d.state==="cleaning"||d.state==="cleanup_failed")this.#show({phase:"testing"});
        return;
      }
      if(op.state==="not_committed") {
        const failure={error:op.error?.code,duplicateCamera:duplicateCameraID(op.error?.code,op.error?.camera_id)};
        if(!r.draft) {
          this.#show({unresolved:false,busy:false,...failure,phase:"review"});
          return;
        }
        try {
          this.#rememberDraft(await this.api.draft(r.draft));
          this.#show(failure);
        }catch(error){
          if(["draft_lost","draft_expired"].includes(managementCode(error)))await this.#lostDraft();
          this.#show({unresolved:false,phase:this.view.draft?"review":"editing"});
          this.#error(error);
        }
        return;
      }
      if(op.state==="not_found"&&this.#rejected) {
        const previous=this.#previous;
        if(previous){this.#remember(previous);if(previous.draft)this.#rememberDraft(await this.api.draft(previous.draft));}
        else{this.storage.clear();this.#record=undefined;}
        this.#show({setupPreset:previous?.setupPreset,busy:false,unresolved:false,phase:this.view.draft?"review":"editing"});return;
      }
      // An expired save, rename or removal cannot be told apart from one that
      // never happened; the camera list shows which.
      if ((r.kind === "save" || r.candidate && !r.draft) && (op.state === "expired" || op.state === "not_found" && Date.now() >= r.expires)) {
        this.storage.clear();
        this.#record = undefined;
        this.#show({ phase: "canceled", draft: undefined, test: undefined, setupPreset: undefined, busy: false, unresolved: false,
          error: "receipt_expired", canRetrySave: false, canAbandon: false });
        return;
      }
      // Unknown/missing records never manufacture a new save or recreate secret input.
      this.#show({busy:false,error:op.state==="expired"?"receipt_expired":"operation_in_progress",canAbandon:r.kind!=="save",canRetrySave:op.state==="not_found"&&r.kind==="save"&&!!r.draft&&!!r.catalog&&!!r.revision&&r.epoch===this.capabilities?.runtime_epoch&&Date.now()<r.expires});
    }catch(error){
      const code=managementCode(error);
      if(code==="draft_lost"||code==="draft_expired") {
        try{await this.#lostDraft()}catch(storageError){this.#error(storageError);return;}
      }
      this.#error(error);
    } finally {
      if (!this.view.unresolved) {
        if(r.candidate)settleOperation(r.candidate,{operation_key:r.key,runtime_epoch:r.epoch});
        if(!fromMutation)this.#settleConnection();
      }
    }
  }
  async test(video:HTMLVideoElement) {
    if(this.view.busy||this.view.unresolved)return;
    const d=this.view.draft;if(!d)return;
    const generation=++this.#generation;
    let preview:Preview|undefined, operation:string|undefined;
    try {
      this.#preview?.close();preview=this.previewFactory(video);this.#preview=preview;
      this.#show({phase:"testing",busy:true,error:undefined});
      const offer=await preview.offer();if(generation!==this.#generation)return;
      const m=this.#begin("test");operation=m.operation_key;
      const result=await this.api.test(d.id,{...m,expected_revision:d.revision,offer});
      this.#mutating=false;
      if(this.#record)this.#remember({...this.#record,test:result.id});
      this.#show({test:result,unresolved:false,busy:false});
      if(generation!==this.#generation){await this.cancelTest();return;}
      if(result.answer)await preview.answer(result.answer);
      const until=Math.min(Date.parse(result.expires_at),Date.now()+21000);
      while(generation===this.#generation&&!this.#disposed) {
        const status=await this.api.testStatus(d.id,result.id);if(generation!==this.#generation)return;this.#show({test:status});
        if(["failed","canceled","passed"].includes(status.stage)&&status.cleanup==="confirmed") {
          const draft=await this.api.draft(d.id);
          if(generation===this.#generation&&this.#record?.key===operation)this.#rememberDraft(draft);
          return;
        }
        if(Date.now()>=until) {await this.cancelTest();return;}
        const evidence=await preview.evidence();
        if(generation!==this.#generation)return;
        if(evidence&&status.source_media_observed) {
          const complete=this.#begin("complete",{test:result.id});operation=complete.operation_key;
          const passed=await this.api.complete(d.id,result.id,{...complete,expected_revision:d.revision,evidence});
          this.#show({test:passed});this.#rememberDraft(await this.api.draft(d.id));
          this.#mutating=false;if(generation!==this.#generation)await this.cancelTest();return;
        }
        await delay(250);
      }
    }catch(error){if(operation?this.#record?.key===operation:generation===this.#generation)await this.#failed(error)}finally{
      if(operation&&this.#record?.key===operation)this.#mutating=false;
      preview?.close();if(this.#preview===preview){this.#preview=undefined;if(generation===this.#generation)this.#show({busy:false})}
    }
  }
  async cancelTest() {
    if(!this.#preview&&this.view.phase!=="testing"&&!["testing","cleaning","cleanup_failed"].includes(this.view.draft?.state??""))return;
    ++this.#generation;this.#preview?.close();
    // Negotiation is settled by its original operation before a cancel can be keyed.
    if(this.#mutating){this.#show({unresolved:true});return;}
    const d=this.view.draft,t=this.view.test??d?.test;if(!d||!t){this.#show({phase:"review",busy:false});return;}
    try{const m=this.#begin("cancel_test",{test:t.id});this.#show({test:await this.api.cancelTest(d.id,t.id,m)});this.#rememberDraft(await this.api.draft(d.id))}
    catch(error){await this.#failed(error)}finally{this.#mutating=false}
  }
  async cancel() {
    if(this.view.unresolved||this.#mutating||(this.view.busy&&this.view.phase==="saving"))return false;
    ++this.#generation;this.#preview?.close();
    const d=this.view.draft;
    if(!d){try{this.storage.clear();this.#record=undefined;this.#show({phase:"canceled",setupPreset:undefined})}catch(error){this.#error(error)}return this.view.phase==="canceled";}
    try{const m=this.#begin("cancel");this.#rememberDraft(await this.api.cancel(d.id,m));this.storage.clear();this.#record=undefined;this.#show({setupPreset:undefined})}
    catch(error){await this.#failed(error)}finally{this.#mutating=false}
    return this.view.phase==="canceled";
  }
  async close() {
    if(this.view.saved){try{this.storage.clear();this.#record=undefined}catch(error){this.#error(error)}return;}
    if(this.view.phase==="testing")await this.cancelTest();
    if(!this.view.unresolved&&!this.#mutating)await this.cancel();
  }
  abandon() {
    if(!this.view.canAbandon||this.#record?.kind==="save")return;
    try{this.storage.clear();this.#record=undefined;this.#show({phase:"editing",draft:undefined,test:undefined,saved:undefined,setupPreset:undefined,error:undefined,unresolved:false,canAbandon:false})}catch(error){this.#error(error)}
    this.#settleConnection();
  }
  reset() {
    if(!this.view.unresolved&&!this.#mutating&&(this.view.saved||this.view.phase==="canceled")) {
      try{this.storage.clear();this.#record=undefined;this.#show({phase:"editing",draft:undefined,test:undefined,saved:undefined,setupPreset:undefined,credentialTarget:undefined,error:undefined,duplicateCamera:undefined,canAbandon:false})}catch(error){this.#error(error)}
    }
  }
  async watch() {if(this.view.saved)await this.refresh(this.view.saved.catalog_revision);}
  dispose() {this.#disposed=true;++this.#generation;this.#preview?.close();}
}
