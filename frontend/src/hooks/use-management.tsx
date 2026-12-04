import { useEffect, useRef, useState } from "preact/hooks";
import type { AppProps } from "../app";
import type { CatalogRevision, StreamRef } from "../services/contracts";
import { ManagementClient, ManagementFailure } from "../services/management-api";
import { ManagementController } from "../services/management-controller";
import { RecoveryStorage, RECOVERY_STORAGE_KEY } from "../services/management-storage";
import type { SourceRecovery } from "../services/source-recovery";
import { useOptional } from "../components/lazy-management";
import type { ManagementMode } from "../components/camera-management";
import type { PlayerViewpoints } from "../components/player";

export interface ManagementHostProps {
  viewer: AppProps;
  refresh(minimum?:CatalogRevision):Promise<CatalogRevision|undefined>;
  recovered():Promise<void>;
  onChange(props:Partial<AppProps>):void;
}
/** How often the settings drawer asks how many people watch its camera. */
const VIEWERS_MS = 4000;
const loadPlayerTools = () => import("../components/player-tools");
type PlayerToolsProps = Parameters<Awaited<ReturnType<typeof loadPlayerTools>>["default"]>[0];

function OptionalPlayerTools(props: PlayerToolsProps) {
  const { Content, failed } = useOptional(loadPlayerTools);
  return Content ? <Content {...props} /> : failed ? <p role="status">Couldn’t load controls.</p> : null;
}
const playerTools: AppProps["playerTools"] = (camera, stream, epoch, live, stale) => {
  const clips = Boolean(stream.can_capture_clips || camera.can_replay_device_recordings || camera.streams.some(profile => profile.can_replay_clips));
  const talk = Boolean(camera.can_talk && epoch && !stale);
  return clips || talk ? <OptionalPlayerTools key={epoch} camera={camera} stream={stream} epoch={epoch} live={live} clips={clips} talk={talk} /> : null;
};
// This complete integration is a separately loaded module. The existing viewer
// keeps rendering while management capability and recovery status are fetched.
export default function ManagementHost({viewer,refresh,recovered,onChange}:ManagementHostProps) {
  const [version,update]=useState(0),[open,setOpen]=useState(false),[mode,setMode]=useState<ManagementMode>("manual"),[watchSelection,setWatchSelection]=useState<StreamRef>();
  // The stream whose Reconnect confirmation is open, and the drawer camera's viewers.
  const [recovering,setRecovering]=useState<StreamRef>(),[viewers,setViewers]=useState<{id:string;count?:number|undefined}>(),[ask,askAgain]=useState(0);
  const latest=useRef({viewer,refresh,recovered});latest.current={viewer,refresh,recovered};
  const recovery=useRef<{ reset: SourceRecovery; Dialog: typeof import("../components/camera-recovery").default } | undefined>(undefined);
  const [client]=useState(()=>new ManagementClient());
  const [Picker,setPicker]=useState<PlayerViewpoints["Picker"]>();
  const [manager]=useState(()=>{
    let storage:Storage;
    try{storage=sessionStorage}catch{storage={getItem(){throw Error()},setItem(){throw Error()},removeItem(){throw Error()}} as unknown as Storage}
    return new ManagementController(client,new RecoveryStorage(storage),()=>update(n=>n+1),async minimum=>{
      const revision=await latest.current.refresh(minimum);if(!revision)throw new ManagementFailure();return revision;
    });
  });
  useEffect(()=>{
    let active=true;
    void manager.init().then(()=>{
      // A change restored after a reload reopens where it was made, to say how it ended.
      if(active&&(manager.view.draft||manager.view.saved||manager.view.change||manager.view.unresolved||manager.view.error==="receipt_expired"))setOpen(true);
    });
    const hidden=()=>{if(document.visibilityState==="hidden")void manager.cancelTest()};
    const pagehide=()=>{void manager.cancelTest()};
    document.addEventListener("visibilitychange",hidden);window.addEventListener("pagehide",pagehide);
    return()=>{active=false;document.removeEventListener("visibilitychange",hidden);window.removeEventListener("pagehide",pagehide);manager.dispose()};
  },[manager]);
  const caps=manager.capabilities, storageReady=manager.view.storageReady;
  const mayReconnect=viewer.catalog.cameras.some(camera=>camera.streams.some(stream=>stream.can_reconnect));
  useEffect(()=>{
    if(!caps||!storageReady||recovery.current)return;
    // A pending reset can require reconciliation even after the grant is gone.
    const key=RECOVERY_STORAGE_KEY+".reset";
    try{if(!mayReconnect&&!manager.storage.storage.getItem(key))return}catch{return}
    let active=true;
    void import("../components/camera-recovery").then(async({SourceRecovery, default: Dialog})=>{
      if(!active)return;
      const reset=new SourceRecovery(manager.api,new RecoveryStorage(manager.storage.storage,key),caps,
        ()=>update(n=>n+1),async()=>{await latest.current.refresh()},async ref=>{
          const selected=latest.current.viewer.viewer?.selection;
          if(selected?.camera_id===ref.camera_id&&selected.stream_id===ref.stream_id)await latest.current.recovered();
        });
      recovery.current={reset,Dialog};
      await reset.init();
      update(n=>n+1);
    }).catch(()=>{});
    return()=>{active=false};
  },[manager,caps,storageReady,mayReconnect]);
  const reset=recovery.current?.reset, RecoveryDialog=recovery.current?.Dialog;
  const {view}=manager,cameras=viewer.catalog.cameras,current=viewer.viewer;
  const hasViewpoints = Boolean(current?.presentation.actions?.onMove);
  useEffect(() => {
    if (hasViewpoints && !Picker) void import("../components/viewpoint-picker").then(module => setPicker(() => module.default), () => {});
  }, [hasViewpoints, Picker]);
  // The saved camera the settings drawer shows.
  const settingsID=open?view.credentialTarget?.id??(view.draft?.credential_update?view.draft.candidate_id:undefined)??(view.saved?.credentials_updated?view.saved.camera_id:undefined):undefined;
  const camera=cameras.find(item=>item.id===settingsID);
  // Only the manager who added a camera reads and changes its settings.
  const editable=Boolean(camera?.can_update_credentials);
  const removable=Boolean(camera?.can_remove);
  // The camera on screen reads this page's state, as its rail row does; any
  // other reads the server's.
  const shown=Boolean(current&&settingsID&&current.selection.camera_id===settingsID&&current.presentation.state!=="unknown");
  const watching=shown&&["connecting","playing","reconnecting"].includes(current?.presentation.state??"");
  const live=shown&&current?.presentation.state==="playing"&&!current.presentation.paused;
  // The viewer's actions are new on every render, so only whether Stop exists
  // is a dependency; the latest one runs.
  const canStop=Boolean(current?.presentation.actions?.onStop);
  // The first of the camera's streams whose source a reset would restore.
  const needs=camera?.streams.find(item=>item.can_reconnect&&(item.recovery_required||reset?.unresolved&&reset.ref?.camera_id===camera.id&&reset.ref.stream_id===item.id));
  useEffect(()=>{if(settingsID&&(editable||removable))void manager.loadSettings(settingsID)},[settingsID,editable,removable]);
  // The server refuses a new address or sign-in, and a removal, while anyone
  // watches, so the drawer keeps the count current. Hidden pages skip the request.
  useEffect(()=>{
    if(!settingsID||view.saved||(!editable&&!removable))return;
    let active=true,timer:ReturnType<typeof setTimeout>|undefined;
    const poll=async()=>{
      if(document.visibilityState!=="hidden"){
        let count:number|undefined;
        try{count=editable?await client.viewers(settingsID):(await client.settings(settingsID)).active_viewers}catch{}
        if(!active)return;
        setViewers(last=>last?.id===settingsID&&last.count===count?last:{id:settingsID,count});
      }
      timer=setTimeout(poll,VIEWERS_MS);
    };
    void poll();
    return()=>{active=false;clearTimeout(timer)};
  },[settingsID,Boolean(view.saved),editable,removable,Boolean(view.draft?.fenced),ask]);
  const openSettings=(id:string,movement=false,remove=false)=>{
    const name=latest.current.viewer.catalog.cameras.find(camera=>camera.id===id)?.name;
    setOpen(true);
    void (async()=>{
      if(movement){
        await manager.watch();
        setWatchSelection({camera_id:id,stream_id:"default"});
      }
      await manager.openCredentials({id,name,movement,remove});
    })().catch(()=>{});
  };
  // A Reconnect confirmation closes once the reset is known to have happened.
  const settle=(work:Promise<void>)=>{void work.then(()=>{if(reset&&!reset.unresolved&&!reset.error)setRecovering(undefined)})};
  const canManage=Boolean(caps?.can_manage_cameras);
  useEffect(()=>{onChange({watchSelection,
    viewpointPicker:Picker?{client,Picker}:undefined,
    playerTools,
    onAddCamera:canManage?next=>{manager.reset();setMode(next??"manual");setOpen(true)}:undefined,
    cameraSettings:(item,remove)=>canManage||item.can_configure_movement||item.can_move?()=>openSettings(item.id,false,remove):undefined,
    onReconnect:reset?setRecovering:undefined,
    recoveryPending:reset?.unresolved?reset.ref:undefined,
    management:open?{view,actions:{
      submit:(input,preset)=>{void manager.submit(input,preset)},importFiles:(yaml,env)=>{void manager.importFiles(yaml,env)},test:video=>{void manager.test(video)},
      submitCredentials:credentials=>{void manager.submitCredentials(credentials)},checkAndSave:(video,credentials,endpoint,stop)=>{void manager.checkAndSave(video,credentials,endpoint,stop)},openSettings,
      rename:name=>{void manager.rename(name)},remove:stop=>{void manager.remove(stop)},
      retrySave:()=>{void manager.retrySave()},abandon:()=>manager.abandon(),reset:()=>manager.reset(),cancelTest:()=>{void manager.cancelTest()},save:()=>{void manager.save()},recover:()=>{void manager.recover()},
      cancel:()=>{void manager.cancel().then(()=>{if(!manager.view.unresolved)setOpen(false)})},
      close:()=>{setOpen(false);void manager.close().catch(()=>{})},
      watch:id=>{void manager.watch().then(()=>{
        const current=latest.current.viewer.viewer?.selection;
        if(manager.view.saved?.credentials_updated&&current?.camera_id===id&&current.stream_id==="default") {
          void latest.current.recovered().catch(()=>{});
        } else setWatchSelection({camera_id:id,stream_id:"default"});
        setOpen(false);void manager.close().catch(()=>{});
      }).catch(()=>{})},
      switchConnection:async()=>{if(!await manager.cancel())return false;manager.reset();return true},
    },mode,settings:{camera,viewers:viewers?.id===settingsID?viewers?.count:undefined,watching,state:shown?current?.presentation.state:camera?.availability,
      controls:{client,live,onSaved:async revision=>{await latest.current.refresh(revision)}},
      viewpointScope:caps?.recovery_scope,catalogRevision:viewer.catalog.revision,
      stopWatching:watching&&canStop?()=>{void Promise.resolve(latest.current.viewer.viewer?.presentation.actions?.onStop?.()).catch(()=>{}).finally(()=>askAgain(n=>n+1))}:undefined,
      reconnect:reset&&camera&&needs?()=>setRecovering({camera_id:camera.id,stream_id:needs.id}):undefined}}:undefined,
  });},[version,open,mode,watchSelection,viewers,camera,watching,live,shown&&current?.presentation.state,canStop,needs?.id,canManage,Picker,
    viewer.catalog.revision?.runtime_epoch,viewer.catalog.revision?.generation]);
  const target=recovering&&cameras.find(item=>item.id===recovering.camera_id);
  return recovering&&reset&&RecoveryDialog?<RecoveryDialog name={target?.name??"this camera"} busy={reset.busy} unresolved={reset.unresolved} error={reset.error} disabled={!view.storageReady}
    onConfirm={()=>settle(reset.confirm(recovering))} onCheck={()=>settle(reset.check())} onClose={()=>setRecovering(undefined)}/>:null;
}
