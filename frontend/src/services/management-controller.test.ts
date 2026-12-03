import { beforeEach, expect, it, vi } from "vitest";
import type { CameraChange, CameraSettings, Capabilities, DraftReview, Mutation, OperationKind, OperationResult, TestResult } from "./contracts";
import { ManagementFailure, type ManagementAPI } from "./management-api";
import { ManagementController } from "./management-controller";
import { CREDENTIAL_RECOVERY_KEY, RECOVERY_STORAGE_KEY, RecoveryStorage } from "./management-storage";

const caps:Capabilities={can_manage_cameras:true,recovery_scope:"scope",runtime_epoch:"epoch"};
const input={name:"PRIVATE-NAME",endpoint:"rtsp://localhost:18556/PRIVATE-PATH",authentication:"credentials" as const,credentials:{username:"PRIVATE-USER",password:"PRIVATE-PASSWORD"}};
const revision={runtime_epoch:"epoch",generation:1};
const cameraSettings:CameraSettings={camera_id:"existing",name:"Existing",endpoint:"rtsp://camera.local:554/live",dial_address:"192.0.2.10:554",authentication:"credentials",catalog_revision:revision};
beforeEach(()=>sessionStorage.clear());
function fixture(){
 let draft:DraftReview={id:"draft",candidate_id:"candidate",revision:1,runtime_epoch:"epoch",expires_at:new Date(Date.now()+900000).toISOString(),name:input.name,endpoint:input.endpoint,authentication:"credentials",credentials_present:true,warnings:[],state:"ready"};
 let currentCaps=caps;
 const operations=new Map<string,OperationResult>(),drop=new Set<OperationKind>();
 const preview={offer:vi.fn(async()=>({type:"offer" as const,sdp:"v=0\r\n"})),answer:vi.fn(async()=>{}),evidence:vi.fn(async()=>({method:"frames_decoded",frames:3,width:640,height:360,paused:false})),close:vi.fn()};
 const test=():TestResult=>({id:"test",attempt_key:"attempt",draft_revision:draft.revision,expires_at:new Date(Date.now()+20000).toISOString(),stage:"browser_playback",answer:{type:"answer",sdp:"v=0\r\n"},source_media_observed:true,browser_frames_reported:false,cleanup:"pending"});
 function done<T>(kind:OperationKind,m:Mutation,result:T){
  operations.set(m.operation_key,{operation_key:m.operation_key,kind,state:"succeeded",runtime_epoch:"epoch",draft_id:draft.id,candidate_id:draft.candidate_id,...(kind==="save"?{saved:{camera_id:"candidate",catalog_revision:{...revision,generation:2}}}:{})});
  if(drop.has(kind)){drop.delete(kind);throw new ManagementFailure()}
  return result;
 }
 function changed(kind:OperationKind,m:Mutation,result:CameraChange){
  operations.set(m.operation_key,{operation_key:m.operation_key,kind,state:"succeeded",runtime_epoch:"epoch",candidate_id:result.camera_id,change:result});
  if(drop.has(kind)){drop.delete(kind);throw new ManagementFailure()}
  return result;
 }
 const api:ManagementAPI={
  capabilities:vi.fn(async()=>currentCaps),draft:vi.fn(async()=>structuredClone(draft)),
  operation:vi.fn(async (key:string):Promise<OperationResult>=>operations.get(key)??{operation_key:key,kind:"create",state:"not_found",runtime_epoch:"epoch"}),
  create:vi.fn(async request=>done("create",request,structuredClone(draft))),
  credentialDraft:vi.fn(async request=>{
    draft={...draft,candidate_id:request.camera_id,credential_update:true,endpoint:request.endpoint??"",state:"ready",warnings:[]};
    delete draft.test;
    return done("create",request,structuredClone(draft));
  }),
  import:vi.fn(async request=>done("import",request,structuredClone(draft))),
  patch:vi.fn(async(_id,request)=>{draft={...draft,revision:draft.revision+1,state:"ready"};delete draft.test;return done("patch",request,structuredClone(draft))}),
  cancel:vi.fn(async(_id,request)=>{draft={...draft,state:"canceled"};return done("cancel",request,structuredClone(draft))}),
  test:vi.fn(async(_id,request)=>{draft={...draft,state:"testing",test:test()};return done("test",request,draft.test!)}),
  testStatus:vi.fn(async()=>draft.test!),
  complete:vi.fn(async(_id,_test,request)=>{draft={...draft,state:"tested",test:{...draft.test!,stage:"passed",cleanup:"confirmed",browser_frames_reported:true}};return done("complete",request,draft.test!)}),
  cancelTest:vi.fn(async(_id,_test,request)=>{draft={...draft,state:"ready",test:{...draft.test!,stage:"canceled",cleanup:"confirmed"}};return done("cancel_test",request,draft.test!)}),
  save:vi.fn(async request=>done("save",request,{camera_id:"candidate",catalog_revision:{...revision,generation:2}})),
  reconnect:vi.fn(async()=>({affected:[],closed_sessions:[]})),
  settings:vi.fn(async(id:string)=>({...cameraSettings,camera_id:id})),
  rename:vi.fn(async(id,request)=>changed("rename",request,{camera_id:id,catalog_revision:{...revision,generation:2}})),
  remove:vi.fn(async(id,request)=>changed("remove",request,{camera_id:id,catalog_revision:{...revision,generation:2},removed:true,...(request.stop_viewers?{stopped_sessions:2}:{})})),
  stopViewers:vi.fn(async(_id,request)=>{draft={...draft,fenced:true};return done("stop_viewers",request,structuredClone(draft))}),
 };
 const refresh=vi.fn(async()=>revision);
 const storage=new RecoveryStorage(sessionStorage);
 const build=()=>new ManagementController(api,storage,vi.fn(),refresh,()=>preview);
 return {api,drop,operations,preview,refresh,storage,build,setCaps:(c:Capabilities)=>{currentCaps=c}};
}
it.each(["create","import","patch","complete","cancel","save"] as const)("resolves a lost %s response through its original operation without replay",async kind=>{
 const f=fixture(),c=f.build();await c.init();
 if(kind!=="create"&&kind!=="import")await c.submit(input);
 if(kind==="complete"||kind==="save"){
  if(kind==="complete")f.drop.add(kind);
  await c.test(document.createElement("video"));
 }
 f.drop.add(kind);
 if(kind==="create"||kind==="patch")await c.submit(input);
 if(kind==="import")await c.importFiles(new File(["yaml"],"camera.yaml"));
 if(kind==="cancel")await c.cancel();
 if(kind==="save")await c.save();
 expect(f.api.operation).toHaveBeenCalled();expect(c.view.unresolved).toBe(false);
 const method=kind==="complete"?f.api.complete:kind==="import"?f.api.import:f.api[kind];expect(method).toHaveBeenCalledTimes(1);
 const persisted=sessionStorage.getItem(RECOVERY_STORAGE_KEY)??"";
 for(const secret of [input.name,input.endpoint,input.credentials.username,input.credentials.password])expect(persisted).not.toContain(secret);
 if(kind==="save")expect(c.view.saved?.camera_id).toBe("candidate");
});
it("recovers a lost preview negotiation and cancels it without opening a second peer",async()=>{
 const f=fixture(),c=f.build();await c.init();await c.submit(input);f.drop.add("test");await c.test(document.createElement("video"));
 expect(f.api.test).toHaveBeenCalledOnce();expect(c.view.phase).toBe("testing");
 f.drop.add("cancel_test");await c.cancelTest();expect(f.api.cancelTest).toHaveBeenCalledOnce();expect(c.view.draft?.state).toBe("ready");expect(c.view.unresolved).toBe(false);
});
it("opens the authorized duplicate camera and recovers a lost credential draft without replaying the password", async () => {
 const f=fixture(),c=f.build();await c.init();await c.submit(input);
 vi.mocked(f.api.test).mockImplementationOnce(async (_id, request) => {
  f.operations.set(request.operation_key,{operation_key:request.operation_key,kind:"test",state:"not_committed",runtime_epoch:"epoch",
    error:{code:"duplicate_camera",message:"Address in use",retryable:false,camera_id:"existing"}});
  throw new ManagementFailure();
 });
 await c.test(document.createElement("video"));
 expect(c.view.duplicateCamera).toBe("existing");
 await c.openCredentials({id:c.view.duplicateCamera!});
 expect(f.api.cancel).toHaveBeenCalledOnce();
 expect(c.view.draft).toBeUndefined();
 f.drop.add("create");
 await c.submitCredentials({username:"",password:"replacement-secret"});
 expect(f.api.credentialDraft).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
  camera_id:"existing",credentials:{username:"",password:"replacement-secret"},
 }));
 expect(c.view.draft?.credential_update).toBe(true);
 expect(c.view.draft?.candidate_id).toBe("existing");
 expect(c.view.unresolved).toBe(false);
 expect(sessionStorage.getItem(RECOVERY_STORAGE_KEY)).toBeNull();
 const persisted=sessionStorage.getItem(CREDENTIAL_RECOVERY_KEY);
 expect(persisted).not.toBeNull();
 expect(persisted).not.toContain("replacement-secret");
});
it("recovers a durable Save after reload even with a different epoch and no management permission",async()=>{
 const f=fixture(),c=f.build();await c.init();await c.submit(input);await c.test(document.createElement("video"));await c.save();
 const record=f.storage.read(caps)!;expect(record.kind).toBe("save");
 f.setCaps({...caps,runtime_epoch:"restarted",can_manage_cameras:false});
 const reloaded=f.build();await reloaded.init();expect(reloaded.view.saved?.camera_id).toBe("candidate");expect(f.api.save).toHaveBeenCalledOnce();expect(reloaded.capabilities?.runtime_epoch).toBe("restarted");
});
it("carries the chosen setup through draft and Save recovery without recording connection details", async () => {
 const f=fixture(), original=f.build();
 await original.init();
 await original.submit(input, "tapo-c260");
 expect(f.api.create).toHaveBeenCalledOnce();
 expect(vi.mocked(f.api.create).mock.calls[0]![0]).not.toHaveProperty("setupPreset");
 expect(f.storage.read(caps)?.setupPreset).toBe("tapo-c260");
 original.dispose();

 const draft=f.build();
 await draft.init();
 expect(draft.view.draft?.id).toBe("draft");
 expect(draft.view.setupPreset).toBe("tapo-c260");
 await draft.submit(input, "tapo-c260");
 await draft.test(document.createElement("video"));
 await draft.save();
 expect(f.storage.read(caps)).toMatchObject({kind:"save",setupPreset:"tapo-c260"});
 for(const detail of [input.name,input.endpoint,input.credentials.username,input.credentials.password]) {
  expect(sessionStorage.getItem(RECOVERY_STORAGE_KEY)).not.toContain(detail);
 }
 draft.dispose();

 const recovered=f.build();
 await recovered.init();
 expect(recovered.view.saved?.camera_id).toBe("candidate");
 expect(recovered.view.setupPreset).toBe("tapo-c260");
 expect(f.api.save).toHaveBeenCalledOnce();
 recovered.reset();
 await recovered.submit(input);
 expect(recovered.view.setupPreset).toBeUndefined();
 expect(f.storage.read(caps)?.setupPreset).toBeUndefined();
});
it.each(["current", "legacy"])("recovers a %s credential save and keeps it invisible to the older dashboard", async source => {
 const f = fixture();
 if(source==="legacy") {
  f.storage.write({scope:"scope",epoch:"epoch",key:"rotation",kind:"save",candidate:"existing",draft:"rotation-draft",
   expires:Date.now()+60_000});
 } else {
  const c=f.build();
  await c.init();
  await c.openCredentials({id:"existing"});
  await c.submitCredentials({username:"",password:"replacement"});
  await c.test(document.createElement("video"));
  await c.save();
  expect(sessionStorage.getItem(RECOVERY_STORAGE_KEY)).toBeNull();
 }
 const record=f.storage.read(caps)!;
 const saved={camera_id:"existing",catalog_revision:{...revision,generation:2},credentials_updated:true};
 f.operations.set(record.key,{operation_key:record.key,kind:"save",state:"succeeded",runtime_epoch:"epoch",saved});
 const restored=f.build();
 await restored.init();
 expect(restored.view.saved).toEqual(saved);
 expect(f.api.operation).toHaveBeenCalledWith(record.key,record.epoch,record.candidate,"save",record.draft);
 expect(sessionStorage.getItem(RECOVERY_STORAGE_KEY)).toBeNull();
 expect(sessionStorage.getItem(CREDENTIAL_RECOVERY_KEY)).not.toBeNull();
 expect(f.storage.read(caps)).toEqual({...record,credentialUpdate:true});
 await restored.close();
 expect(sessionStorage.getItem(CREDENTIAL_RECOVERY_KEY)).toBeNull();
});
it("never mints another Save while the original outcome is unknown",async()=>{
 const f=fixture(),c=f.build();await c.init();await c.submit(input);await c.test(document.createElement("video"));
 vi.mocked(f.api.save).mockRejectedValue(new ManagementFailure("save_outcome_unknown"));
 vi.mocked(f.api.operation).mockRejectedValue(new ManagementFailure("storage_unavailable"));
 await c.save();const record=sessionStorage.getItem(RECOVERY_STORAGE_KEY);expect(c.view.unresolved).toBe(true);
 await c.save();await c.cancel();expect(f.api.save).toHaveBeenCalledOnce();expect(sessionStorage.getItem(RECOVERY_STORAGE_KEY)).toBe(record);expect(c.view.canAbandon).not.toBe(true);
});
it("blocks cancellation and edits until failed save recovery finishes refreshing the draft", async () => {
 const f = fixture(), c = f.build();
 await c.init();
 await c.openCredentials({id:"existing"});
 await c.submitCredentials({username:"",password:"replacement"});
 await c.test(document.createElement("video"));
 const tested = c.view.draft!;
 let finishRefresh!: (draft:DraftReview) => void;
 const refreshStarted = new Promise<void>(started => {
  vi.mocked(f.api.draft).mockImplementationOnce(() => new Promise(resolve => {
   finishRefresh = resolve;
   started();
  }));
 });
 vi.mocked(f.api.save).mockImplementationOnce(async request => {
  f.operations.set(request.operation_key, {
   operation_key:request.operation_key,kind:"save",state:"not_committed",runtime_epoch:"epoch",
   error:{code:"catalog_revision_conflict",message:"Catalog changed",retryable:false},
  });
  throw new ManagementFailure("catalog_revision_conflict");
 });
 const saving = c.save();
 await refreshStarted;
 expect(c.view).toMatchObject({busy:true,unresolved:true,phase:"recovering"});
 const originalOperation = f.storage.read(caps);
 expect(await c.cancel()).toBe(false);
 await c.submitCredentials({username:"",password:"different"});
 await c.recover();
 expect(f.api.cancel).not.toHaveBeenCalled();
 expect(f.api.patch).not.toHaveBeenCalled();
 expect(f.api.operation).toHaveBeenCalledTimes(1);
 expect(f.storage.read(caps)).toEqual(originalOperation);

 finishRefresh(tested);
 await saving;
 expect(c.view).toMatchObject({busy:false,unresolved:false,error:"catalog_revision_conflict"});
 expect(await c.cancel()).toBe(true);
 expect(c.view.phase).toBe("canceled");
 expect(f.storage.read(caps)).toBeUndefined();
 await c.openCredentials({id:"existing"});
 expect(c.view.draft).toBeUndefined();
 expect(c.view.phase).toBe("editing");
});
it.each(["expired", "not_found"] as const)("lets a restored tab dismiss a credential save with result %s", async state => {
 const f = fixture(), c = f.build();
 f.storage.write({scope:"scope",epoch:"epoch",key:"rotation",kind:"save",candidate:"existing",
   draft:"rotation-draft",revision:1,catalog:revision,expires:Date.now()-1});
 f.operations.set("rotation",{operation_key:"rotation",kind:"save",state,runtime_epoch:"epoch"});
 await c.init();
 expect(f.api.operation).toHaveBeenCalledWith("rotation","epoch","existing","save","rotation-draft");
 expect(c.view.error).toBe("receipt_expired");
 expect(c.view.unresolved).toBe(false);
 expect(f.storage.read(caps)).toBeUndefined();
 expect(f.api.save).not.toHaveBeenCalled();
 await c.close();
 await c.openCredentials({id:"existing"});
 expect(c.view.credentialTarget?.id).toBe("existing");
 expect(c.view.phase).toBe("editing");
});
it("blocks mutations before sending anything when browser storage is unavailable",async()=>{
 const f=fixture();const storage=new RecoveryStorage({setItem(){throw Error()},getItem(){return null},removeItem(){}} as unknown as Storage);
 const c=new ManagementController(f.api,storage,vi.fn(),f.refresh);await c.init();await c.submit(input);
 expect(c.view.storageReady).toBe(false);expect(c.view.error).toBe("recovery_storage_unavailable");expect(f.api.create).not.toHaveBeenCalled();
});
it("visibility cancellation does not invalidate an already cleaned successful test",async()=>{
 const f=fixture(),c=f.build();await c.init();await c.submit(input);await c.test(document.createElement("video"));await c.cancelTest();
 expect(c.view.draft?.state).toBe("tested");expect(f.api.cancelTest).not.toHaveBeenCalled();
});
it.each(["cancel", "retest"])("ignores a delayed terminal preview draft after %s", async action => {
 const f = fixture(), c = f.build();
 await c.init();
 await c.openCredentials({id:"existing"});
 await c.submitCredentials({username:"",password:"replacement"});
 const ready = c.view.draft!;
 let finish!: (draft:DraftReview) => void;
 const started = new Promise<void>(resolveStarted => {
  vi.mocked(f.api.draft).mockImplementationOnce(() => new Promise(resolve => {
   finish = resolve;
   resolveStarted();
  }));
 });
 const readStatus = vi.mocked(f.api.testStatus).getMockImplementation()!;
 vi.mocked(f.api.testStatus).mockImplementationOnce(async (...args) => ({
  ...await readStatus(...args),stage:"failed",cleanup:"confirmed",
 }));
 const preview = c.test(document.createElement("video"));
 await started;
 const staleTest = c.view.test!;
 if(action==="cancel") {
  expect(await c.cancel()).toBe(true);
 } else {
  await c.cancelTest();
  await c.test(document.createElement("video"));
  expect(c.view.draft?.state).toBe("tested");
 }
 const currentDraft = c.view.draft;
 const currentPhase = c.view.phase;
 const currentRecord = f.storage.read(caps);
 finish({...ready,test:staleTest});
 await preview;
 expect(c.view.draft).toEqual(currentDraft);
 expect(c.view.phase).toBe(currentPhase);
 expect(f.storage.read(caps)).toEqual(currentRecord);
});
it("reload after a lost unsaved draft adopts the new epoch and requires explicit re-entry",async()=>{
 const f=fixture(),c=f.build();await c.init();await c.submit(input);
 f.setCaps({...caps,runtime_epoch:"restarted"});vi.mocked(f.api.operation).mockRejectedValue(new ManagementFailure("draft_lost"));
 const reloaded=f.build();await reloaded.init();expect(reloaded.view.draft).toBeUndefined();expect(reloaded.view.error).toBe("draft_lost");expect(reloaded.capabilities?.runtime_epoch).toBe("restarted");expect(f.api.create).toHaveBeenCalledOnce();
});
it("a missing same-runtime Save may only explicitly retry its exact original inputs/key",async()=>{
 const f=fixture(),c=f.build();await c.init();await c.submit(input);await c.test(document.createElement("video"));
 vi.mocked(f.api.save).mockRejectedValueOnce(new ManagementFailure());
 await c.save();expect(c.view.canRetrySave).toBe(true);expect(c.view.unresolved).toBe(true);
 const original=vi.mocked(f.api.save).mock.calls[0]![0];await c.save();expect(f.api.save).toHaveBeenCalledOnce();
 await c.retrySave();expect(f.api.save).toHaveBeenCalledTimes(2);expect(vi.mocked(f.api.save).mock.calls[1]![0]).toEqual(original);expect(c.view.saved?.camera_id).toBe("candidate");
});
it("confirmed CSRF rejection and absent operation restore the prior recoverable draft",async()=>{
 const f=fixture(),c=f.build();await c.init();await c.submit(input);await c.test(document.createElement("video"));
 vi.mocked(f.api.save).mockRejectedValueOnce(new ManagementFailure("csrf_invalid"));await c.save();
 expect(c.view.unresolved).toBe(false);expect(c.view.draft?.state).toBe("tested");expect(f.storage.read(caps)?.kind).toBe("complete");
 await c.save();expect(c.view.saved?.camera_id).toBe("candidate");
});

it("serializes Save rebase and ignores concurrent submissions without losing its key",async()=>{
 const f=fixture(),c=f.build();await c.init();await c.submit(input);await c.test(document.createElement("video"));
 let finish!:(value:typeof revision)=>void;
 f.refresh.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve}));
 const saving=c.save();await c.save();await c.submit(input);await c.importFiles(new File(["yaml"],"camera.yaml"));await c.cancel();
 expect(f.api.patch).not.toHaveBeenCalled();expect(f.api.import).not.toHaveBeenCalled();expect(f.api.cancel).not.toHaveBeenCalled();
 finish(revision);await saving;expect(f.api.save).toHaveBeenCalledOnce();expect(c.view.saved?.camera_id).toBe("candidate");
});
it("does not settle an in-flight create when a second submit arrives",async()=>{
 const f=fixture(),c=f.build();await c.init();
 const create=vi.mocked(f.api.create).getMockImplementation()!;
 let finish!:()=>void;
 vi.mocked(f.api.create).mockImplementationOnce(async request=>{await new Promise<void>(resolve=>{finish=resolve});return create(request)});
 const pending=c.submit(input);await c.submit(input);expect(c.view.unresolved).toBe(true);expect(f.api.operation).not.toHaveBeenCalled();
 finish();await pending;expect(f.api.create).toHaveBeenCalledOnce();expect(c.view.unresolved).toBe(false);
});

it("late status from a canceled preview cannot close or update its replacement",async()=>{
 const f=fixture();let release!:(value:TestResult)=>void;
 let firstStatus:TestResult|undefined;
 const status=vi.mocked(f.api.testStatus).getMockImplementation()!;
 vi.mocked(f.api.testStatus).mockImplementationOnce(async()=>{firstStatus=await status("draft","test");return new Promise(resolve=>{release=resolve})});
 let secondOffer!:(offer:{type:"offer";sdp:string})=>void;
 const first={...f.preview,close:vi.fn()},second={...f.preview,offer:vi.fn(()=>new Promise<{type:"offer";sdp:string}>(resolve=>{secondOffer=resolve})),close:vi.fn()};let previews=0;
 const c=new ManagementController(f.api,f.storage,vi.fn(),f.refresh,()=>++previews===1?first:second);
 await c.init();await c.submit(input);const old=c.test(document.createElement("video"));await vi.waitFor(()=>expect(release).toBeDefined());
 await c.cancelTest();const next=c.test(document.createElement("video"));release(firstStatus!);await old;
 expect(second.close).not.toHaveBeenCalled();secondOffer({type:"offer",sdp:"v=0\r\n"});await next;
 expect(c.view.draft?.state).toBe("tested");expect(second.answer).toHaveBeenCalled();expect(f.api.complete).toHaveBeenCalledOnce();
});
it("checks and saves a new sign-in in one step, and stops at the first failure",async()=>{
 const video=document.createElement("video");
 const f=fixture(),c=f.build();await c.init();await c.openCredentials({id:"existing"});
 await c.checkAndSave(video,{username:"",password:"replacement"});
 expect(f.api.credentialDraft).toHaveBeenCalledOnce();expect(f.api.test).toHaveBeenCalledOnce();expect(f.api.save).toHaveBeenCalledOnce();
 expect(c.view.saved).toBeTruthy();expect(c.view.error).toBeUndefined();await c.close();
 const g=fixture(),d=g.build();await d.init();await d.openCredentials({id:"existing"});
 // The server refuses the check while anyone watches; the change stays unsaved.
 vi.mocked(g.api.test).mockImplementationOnce(async(_id,request)=>{
  g.operations.set(request.operation_key,{operation_key:request.operation_key,kind:"test",state:"not_committed",runtime_epoch:"epoch",error:{code:"camera_busy",message:"busy",retryable:true}});
  throw new ManagementFailure("camera_busy");
 });
 await d.checkAndSave(video,{username:"",password:"replacement"});
 expect(d.view.error).toBe("camera_busy");expect(g.api.save).not.toHaveBeenCalled();
 // Without new credentials, the change already made is checked again.
 await d.checkAndSave(video);
 expect(g.api.credentialDraft).toHaveBeenCalledOnce();expect(g.api.test).toHaveBeenCalledTimes(2);expect(g.api.save).toHaveBeenCalledOnce();
 expect(d.view.saved).toBeTruthy();
});
const refuse=(f:ReturnType<typeof fixture>,kind:OperationKind,code:"catalog_revision_conflict"|"camera_busy")=>async(_id:string,request:Mutation)=>{
 f.operations.set(request.operation_key,{operation_key:request.operation_key,kind,state:"not_committed",runtime_epoch:"epoch",error:{code,message:"refused",retryable:false}});
 throw new ManagementFailure(code);
};
async function drawer(f:ReturnType<typeof fixture>){
 const c=f.build();await c.init();await c.openCredentials({id:"existing",name:"Existing"});await c.loadSettings("existing");return c;
}
it("renames by the revision its settings were read at and resolves a lost reply by its key",async()=>{
 const f=fixture(),c=await drawer(f);
 expect(c.view.settings?.name).toBe("Existing");
 f.drop.add("rename");await c.rename("Porch");
 expect(f.api.rename).toHaveBeenCalledExactlyOnceWith("existing",expect.objectContaining({name:"Porch",catalog_revision:revision}));
 expect(f.api.operation).toHaveBeenCalledWith(expect.any(String),"epoch","existing","rename",undefined);
 expect(c.view).toMatchObject({change:{camera_id:"existing"},unresolved:false,busy:false,credentialTarget:{id:"existing"}});
 expect(c.view.error).toBeUndefined();
 // The page's list reaches the change, and the settings are read again.
 expect(f.refresh).toHaveBeenCalledWith({...revision,generation:2});expect(f.api.settings).toHaveBeenCalledTimes(2);
 expect(sessionStorage.getItem(CREDENTIAL_RECOVERY_KEY)).toBeNull();
 // A page that missed a newer change is refused and reads the settings again.
 vi.mocked(f.api.rename).mockImplementationOnce(refuse(f,"rename","catalog_revision_conflict"));
 await c.rename("Garage");
 expect(c.view.error).toBe("catalog_revision_conflict");expect(c.view.unresolved).toBe(false);expect(c.view.change).toBeUndefined();
 expect(f.api.settings).toHaveBeenCalledTimes(3);
});
it("cancels an open settings draft before a rename, and waits for its settings",async()=>{
 const f=fixture(),c=f.build();await c.init();await c.openCredentials({id:"existing"});
 await c.rename("Porch");expect(f.api.rename).not.toHaveBeenCalled();
 await c.loadSettings("existing");await c.submitCredentials({username:"",password:"replacement"});
 expect(c.view.draft?.credential_update).toBe(true);
 await c.rename("Porch");
 expect(f.api.cancel).toHaveBeenCalledOnce();expect(f.api.rename).toHaveBeenCalledOnce();
 expect(c.view.draft).toBeUndefined();expect(c.view.credentialTarget?.id).toBe("existing");
 // A late reply for a camera the drawer no longer shows is dropped.
 await c.openCredentials({id:"other"});await c.loadSettings("existing");expect(c.view.settings).toBeUndefined();
});
it.each(["rename","remove"] as const)("restores an unresolved %s after a reload in its camera's drawer",async kind=>{
 const f=fixture(),c=await drawer(f);
 vi.mocked(f.api.operation).mockRejectedValueOnce(new ManagementFailure());
 f.drop.add(kind);await(kind==="rename"?c.rename("Porch"):c.remove());
 expect(c.view.unresolved).toBe(true);
 const record=f.storage.read(caps)!;
 expect(record).toMatchObject({kind,candidate:"existing",credentialUpdate:true});expect(record.draft).toBeUndefined();
 const restored=f.build();await restored.init();
 expect(restored.view.credentialTarget?.id).toBe("existing");
 expect(restored.view.change).toMatchObject({camera_id:"existing",...(kind==="remove"?{removed:true}:{})});
 expect(f.api[kind]).toHaveBeenCalledOnce();expect(f.storage.read(caps)).toBeUndefined();
});
it("drops a rename that can no longer be confirmed after a restart",async()=>{
 const f=fixture();
 f.storage.write({scope:"scope",epoch:"epoch",key:"rename-key",kind:"rename",candidate:"existing",credentialUpdate:true,expires:Date.now()+60_000});
 f.operations.set("rename-key",{operation_key:"rename-key",kind:"rename",state:"expired",runtime_epoch:"epoch",candidate_id:"existing"});
 const c=f.build();await c.init();
 expect(c.view).toMatchObject({error:"receipt_expired",unresolved:false,busy:false,credentialTarget:{id:"existing"}});
 expect(f.storage.read(caps)).toBeUndefined();expect(f.api.rename).not.toHaveBeenCalled();
});
it("removes a camera by its settings' revision, stopping playback only when asked",async()=>{
 const f=fixture(),c=await drawer(f);
 vi.mocked(f.api.remove).mockImplementationOnce(refuse(f,"remove","camera_busy"));
 await c.remove();
 expect(f.api.remove).toHaveBeenLastCalledWith("existing",expect.not.objectContaining({stop_viewers:true}));
 expect(c.view.error).toBe("camera_busy");expect(c.view.change).toBeUndefined();
 await c.remove(true);
 expect(f.api.remove).toHaveBeenLastCalledWith("existing",expect.objectContaining({catalog_revision:revision,stop_viewers:true}));
 expect(c.view.change).toEqual({camera_id:"existing",catalog_revision:{...revision,generation:2},removed:true,stopped_sessions:2});
 // A removed camera has no settings left to read.
 expect(f.api.settings).toHaveBeenCalledOnce();expect(f.refresh).toHaveBeenCalledWith({...revision,generation:2});
 await c.close();expect(sessionStorage.getItem(CREDENTIAL_RECOVERY_KEY)).toBeNull();
});
it("sends a new address once, and starts a new draft for a different one",async()=>{
 const video=document.createElement("video"),moved="rtsp://moved.local:554/live";
 const f=fixture(),c=await drawer(f);
 await c.checkAndSave(video,undefined,moved);
 expect(f.api.credentialDraft).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({camera_id:"existing",credentials:{username:"",password:""},endpoint:moved}));
 expect(f.api.test).toHaveBeenCalledOnce();expect(f.api.save).toHaveBeenCalledOnce();expect(c.view.saved).toBeTruthy();await c.close();
 const g=fixture(),d=await drawer(g);
 await d.submitCredentials({username:"",password:""},"rtsp://first.local/live");
 // The same address keeps the draft; another one replaces it.
 await d.submitCredentials({username:"",password:"replacement"},"rtsp://first.local/live");
 expect(g.api.patch).toHaveBeenCalledOnce();expect(g.api.cancel).not.toHaveBeenCalled();
 await d.submitCredentials({username:"",password:""},moved);
 expect(g.api.cancel).toHaveBeenCalledOnce();expect(g.api.credentialDraft).toHaveBeenCalledTimes(2);
 expect(g.api.credentialDraft).toHaveBeenLastCalledWith(expect.objectContaining({endpoint:moved}));
 expect(d.view.draft?.endpoint).toBe(moved);expect(d.view.credentialTarget?.id).toBe("existing");await d.close();
 // An unchanged address sends none.
 const h=fixture(),e=await drawer(h);await e.checkAndSave(video,{username:"",password:"replacement"});
 expect(vi.mocked(h.api.credentialDraft).mock.calls[0]![0]).not.toHaveProperty("endpoint");
});
it("stops everyone's playback before the check, and recovers a lost stop by its key",async()=>{
 const video=document.createElement("video");
 const f=fixture(),c=await drawer(f);
 f.drop.add("stop_viewers");
 await c.checkAndSave(video,{username:"",password:"replacement"},"",true);
 expect(f.api.stopViewers).toHaveBeenCalledExactlyOnceWith("draft",expect.objectContaining({expected_revision:1}));
 expect(f.api.operation).toHaveBeenCalledWith(expect.any(String),"epoch","existing","stop_viewers",undefined);
 const order=(fn:(...args:never[])=>unknown)=>vi.mocked(fn).mock.invocationCallOrder[0]!;
 expect(order(f.api.credentialDraft)).toBeLessThan(order(f.api.stopViewers));
 expect(order(f.api.stopViewers)).toBeLessThan(order(f.api.test));
 expect(f.api.save).toHaveBeenCalledOnce();expect(c.view.saved).toBeTruthy();await c.close();
 // A draft that already holds the fence is not stopped twice.
 const g=fixture(),d=await drawer(g);
 await d.submitCredentials({username:"",password:"replacement"});await d.stopViewers();
 vi.mocked(g.api.test).mockImplementationOnce(refuse(g,"test","camera_busy") as never);
 await d.checkAndSave(video,undefined,"",true);
 expect(g.api.stopViewers).toHaveBeenCalledOnce();expect(d.view.error).toBe("camera_busy");
});
