import { useEffect, useRef, useState } from "preact/hooks";
import type { CameraSummary, StreamRef } from "../services/contracts";
import { ManagementClient, ManagementFailure } from "../services/management-api";
import { ManagementController } from "../services/management-controller";
import { RecoveryStorage, RECOVERY_STORAGE_KEY } from "../services/management-storage";
import type { SourceRecovery } from "../services/source-recovery";
import { useOptional } from "../components/lazy-management";
import type { ManagementActions } from "../services/management-view";
import type { PlayerViewpoints } from "../components/player";
import { href, navigate, place } from "../shell/router";
import type { ManagementState } from "../stores/management";
import { stores, useStore } from "../stores/store";

const loadPlayerTools = () => import("../components/player-tools");
const loadPatrolStrip = () => import("../screens/live/patrol-strip");
type PlayerToolsProps = Parameters<Awaited<ReturnType<typeof loadPlayerTools>>["default"]>[0];
type PatrolStripProps = Parameters<Awaited<ReturnType<typeof loadPatrolStrip>>["default"]>[0];

function OptionalPatrolStrip(props: PatrolStripProps) {
  const { Content } = useOptional(loadPatrolStrip);
  return Content ? <Content {...props} /> : null;
}

function OptionalPlayerTools(props: PlayerToolsProps) {
  const { Content, failed } = useOptional(loadPlayerTools);
  return Content ? <Content {...props} /> : failed ? <p role="status">Couldn’t load controls.</p> : null;
}
const playerTools: NonNullable<ManagementState["playerTools"]> = (camera, stream, epoch, live, stale) => {
  const clips = Boolean(stream.can_capture_clips || camera.can_replay_device_recordings || camera.streams.some(profile => profile.can_replay_clips));
  const talk = Boolean(camera.can_talk && epoch && !stale);
  return clips || talk ? <OptionalPlayerTools key={epoch} camera={camera} stream={stream} epoch={epoch} live={live} clips={clips} talk={talk} /> : null;
};
// This complete integration is a separately loaded module. The existing viewer
// keeps rendering while management capability and recovery status are fetched.
// It reads the catalog and the session from the page's stores and publishes
// what it offers to the management store.
export default function ManagementHost() {
  // A page's stores never change; a test provides its own before this mounts.
  const [{catalog:list,playback,management:publish}]=useState(()=>stores);
  const {catalog}=useStore(list),current=useStore(playback,state=>state.viewer);
  const [version,update]=useState(0),[watchSelection,setWatchSelection]=useState<StreamRef>();
  // The stream whose Reconnect confirmation is open.
  const [recovering,setRecovering]=useState<StreamRef>();
  const [stopOnly,setStopOnly]=useState(false);
  const recovery=useRef<{ reset: SourceRecovery; Dialog: typeof import("../components/camera-recovery").default } | undefined>(undefined);
  const [ready,setReady]=useState(false);
  const [client]=useState(()=>new ManagementClient());
  const [readSummaries]=useState(()=>client.cameraSummaries?.bind(client));
  const [Picker,setPicker]=useState<PlayerViewpoints["Picker"]>();
  // The camera whose page is open, and what a link to it asked for.
  const [page,setPage]=useState<string>();
  const intent=useRef<{id:string;movement?:boolean;remove?:boolean}|undefined>(undefined);
  // Opening and closing camera pages take turns, so a page waits for the last
  // one's draft to be canceled. While one waits, its page shows nothing yet.
  const turn=useRef<Promise<unknown>>(Promise.resolve()),waiting=useRef(0);
  // Work still waiting its turn is dropped once the host is gone.
  const gone=useRef(false);
  const [manager]=useState(()=>{
    let storage:Storage;
    try{storage=sessionStorage}catch{storage={getItem(){throw Error()},setItem(){throw Error()},removeItem(){throw Error()}} as unknown as Storage}
    return new ManagementController(client,new RecoveryStorage(storage),()=>update(n=>n+1),async minimum=>{
      const revision=await list.refresh(minimum);if(!revision)throw new ManagementFailure();return revision;
    });
  });
  // The camera the change on show belongs to: a page's, or one restored or just saved.
  const changing=({credentialTarget:t,draft:d,saved:s}=manager.view)=>
    t?.id??(d?.credential_update?d.candidate_id:undefined)??(s?.credentials_updated?s.camera_id:undefined);
  useEffect(()=>{
    let active=true;
    const ready=manager.init();
    // Pages open once a change restored after a reload is known.
    turn.current=turn.current.then(()=>ready);
    void ready.then(()=>{
      // A change restored after a reload reopens where it was made, to say how
      // it ended. Add Camera recovers its draft at the routed steps.
      // A removed camera's page says it is not available.
      const v=manager.view,id=changing(v);
      if(!active)return;
      setReady(true);
      if(v.change?.removed)return;
      if(id)navigate(href("camera_connection",id),place.get().camera===id);
    });
    const hidden=()=>{if(document.visibilityState==="hidden")void manager.cancelTest()};
    const pagehide=()=>{void manager.cancelTest()};
    document.addEventListener("visibilitychange",hidden);window.addEventListener("pagehide",pagehide);
    return()=>{active=false;gone.current=true;document.removeEventListener("visibilitychange",hidden);window.removeEventListener("pagehide",pagehide);manager.dispose()};
  },[manager]);
  const caps=manager.capabilities, storageReady=manager.view.storageReady;
  const mayReconnect=catalog.cameras.some(camera=>camera.streams.some(stream=>stream.can_reconnect));
  useEffect(()=>{
    if(!caps||!storageReady||recovery.current)return;
    // A pending reset can require reconciliation even after the grant is gone.
    const key=RECOVERY_STORAGE_KEY+".reset";
    try{if(!mayReconnect&&!manager.storage.storage.getItem(key))return}catch{return}
    let active=true;
    void import("../components/camera-recovery").then(async({SourceRecovery, default: Dialog})=>{
      if(!active)return;
      const reset=new SourceRecovery(manager.api,new RecoveryStorage(manager.storage.storage,key),caps,
        ()=>update(n=>n+1),async()=>{await list.refresh()},async ref=>{
          const selected=playback.get().viewer?.selection;
          if(selected?.camera_id===ref.camera_id&&selected.stream_id===ref.stream_id)await playback.recovered();
        });
      recovery.current={reset,Dialog};
      await reset.init();
      update(n=>n+1);
    }).catch(()=>{});
    return()=>{active=false};
  },[manager,caps,storageReady,mayReconnect]);
  const reset=recovery.current?.reset, RecoveryDialog=recovery.current?.Dialog;
  const {view}=manager,cameras=catalog.cameras;
  const hasViewpoints = Boolean(current?.presentation.actions?.onMove);
  useEffect(() => {
    if (hasViewpoints && !Picker) void import("../components/viewpoint-picker").then(module => setPicker(() => module.default), () => {});
  }, [hasViewpoints, Picker]);
  // The camera of the open page, once the change on show is that camera's.
  const settingsID=page&&changing(view)===page?page:undefined;
  const camera=cameras.find(item=>item.id===settingsID);
  // The first of the camera's streams whose source a reset would restore.
  const reconnectable=camera?.streams.find(item=>item.can_reconnect);
  const requestReset=(ref:StreamRef, stop=false)=>{
    setStopOnly(stop);
    setRecovering(ref);
  };

  // Only the manager who added a camera, or one who may remove it, reads its settings.
  useEffect(()=>{if(settingsID&&!view.settings&&(camera?.can_update_credentials||camera?.can_remove))void manager.loadSettings(settingsID)},[settingsID,camera,Boolean(view.settings)]);
  const queue=(work:()=>unknown)=>{
    waiting.current++;
    turn.current=turn.current.then(()=>gone.current?undefined:work()).catch(()=>{}).finally(()=>{waiting.current--;update(n=>n+1)});
  };
  // A camera's page shows its settings afresh, unless a change to it is under
  // way or was restored, or the link that opened it asked for its removal or
  // its movement setup. `again` starts afresh after a saved change.
  const adding=(v=manager.view)=>!changing(v)&&!v.saved&&Boolean(v.draft||v.unresolved)&&v.phase!=="canceled";
  const start=(id:string,again=false)=>queue(()=>{
    if(adding())return;
    const wish=intent.current?.id===id?intent.current:undefined;
    if(!wish&&!again&&changing()===id)return;
    intent.current=undefined;
    return manager.openCredentials({name:list.get().catalog.cameras.find(camera=>camera.id===id)?.name,...wish,id});
  });
  const openCamera=(id:string)=>{
    setPage(id);start(id);
    return()=>{
      if(intent.current?.id===id)intent.current=undefined;
      setPage(at=>at===id?undefined:at);
      // Leaving the page ends its change, as closing the drawer did.
      queue(async()=>{if(changing()===id){await manager.close();manager.reset()}});
    };
  };
  // A camera's page, at its removal or its movement setup. A camera just added
  // joins the list first.
  const openSettings=(id:string,movement=false,remove=false)=>{
    void (async()=>{
      await manager.watch();
      intent.current={id,movement,remove};
      navigate(href(movement?"camera_pan_tilt":"camera",id));
    })().catch(()=>{});
  };
  // A page whose start waited, behind Add Camera or another change, starts
  // once nothing is left to cancel.
  const free=!adding(view)&&!view.busy&&!view.unresolved&&(!view.draft||view.phase==="canceled"||Boolean(view.saved));
  useEffect(()=>{if(page&&free&&changing(view)!==page)start(page)},[page,free,changing(view)]);
  // A Reconnect confirmation closes once the reset is known to have happened.
  const settle=(work:Promise<void>)=>{void work.then(()=>{if(reset&&!reset.unresolved&&!reset.error)setRecovering(undefined)})};
  const canManage=Boolean(caps?.can_manage_cameras);
  // Without management a camera's movement can still be set up or used, as on
  // a startup camera, so its page offers those settings.
  const changes=(item:CameraSummary)=>canManage||Boolean(item.can_configure_movement||item.can_move);
  useEffect(()=>{
    const actions:ManagementActions={
      submit:(input,preset)=>{void manager.submit(input,preset)},importFiles:(yaml,env)=>{void manager.importFiles(yaml,env)},test:video=>{void manager.test(video)},
      submitCredentials:credentials=>{void manager.submitCredentials(credentials)},checkAndSave:(video,credentials,endpoint,stop)=>{void manager.checkAndSave(video,credentials,endpoint,stop)},openSettings,
      rename:name=>{void manager.rename(name)},remove:stop=>{void manager.remove(stop)},
      retrySave:()=>{void manager.retrySave()},abandon:()=>manager.abandon(),reset:()=>manager.reset(),cancelTest:()=>{void manager.cancelTest()},save:()=>{void manager.save()},recover:()=>{void manager.recover()},
      cancel:()=>manager.cancel(),
      close:()=>{void manager.close().catch(()=>{})},
      watch:id=>{void manager.watch().then(()=>{
        const current=playback.get().viewer?.selection;
        if(manager.view.saved?.credentials_updated&&current?.camera_id===id&&current.stream_id==="default") {
          void playback.recovered().catch(()=>{});
        } else setWatchSelection({camera_id:id,stream_id:"default"});
        void manager.close().catch(()=>{});
      }).catch(()=>{})},
      switchConnection:async()=>{if(!await manager.cancel())return false;manager.reset();return true},
    };
    const other=changing(view);
    publish.set({watchSelection,
    canAdd:ready?canManage:undefined,
    readSummaries:canManage?readSummaries:undefined,
    addCamera:canManage&&!other?{view,actions}:undefined,
    viewpointPicker:Picker?{client,Picker}:undefined,
    playerTools:(camera,stream,epoch,live,stale)=><>
      {ready && stream.capabilities.video && (camera.can_move || camera.can_configure_movement || canManage && camera.can_update_credentials) &&
        <OptionalPatrolStrip camera={camera.id} client={client} revision={catalog.revision} canManage={canManage} />}
      {playerTools(camera,stream,epoch,live,stale)}
    </>,
    onAddCamera:canManage?()=>navigate(href("add")):undefined,
    cameraSettings:(item,remove)=>changes(item)?()=>openSettings(item.id,false,remove):undefined,
    openCamera:item=>changes(item)?()=>openCamera(item.id):undefined,
    onReconnect:reset?requestReset:undefined,
    recoveryPending:reset?.unresolved?reset.ref:undefined,
    // "Done" after a saved change shows the page's settings afresh.
    cameraPage:page?settingsID?{id:page,sections:{view,actions:{...actions,close:()=>start(page,true)},
      settings:{camera,controls:{client,onSaved:async revision=>{await list.refresh(revision)}},
        viewpointScope:caps?.recovery_scope,catalogRevision:catalog.revision,
        reconnect:reset&&camera&&reconnectable?()=>requestReset({camera_id:camera.id,stream_id:reconnectable.id}):undefined,
        stopPlayback:reset&&camera&&reconnectable?()=>requestReset({camera_id:camera.id,stream_id:reconnectable.id},true):undefined}}}
      // Another camera's open change keeps this page's settings back.
      :{id:page,held:waiting.current?undefined:other,adding:adding(view)}:undefined,
  });},[version,ready,watchSelection,camera,reconnectable?.id,canManage,Picker,page,catalog.revision?.runtime_epoch,catalog.revision?.generation]);
  const target=recovering&&cameras.find(item=>item.id===recovering.camera_id);
  return recovering&&reset&&RecoveryDialog?<RecoveryDialog name={target?.name??"this camera"} stopOnly={stopOnly} busy={reset.busy} unresolved={reset.unresolved} error={reset.error} disabled={!view.storageReady}
    onConfirm={()=>settle(reset.confirm(recovering))} onCheck={()=>settle(reset.check())} onClose={()=>setRecovering(undefined)}/>:null;
}
