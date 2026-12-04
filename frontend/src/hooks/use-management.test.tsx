import {render,screen,fireEvent,waitFor,cleanup} from '@testing-library/preact';
import {afterEach,expect,it,vi} from 'vitest';
import {useState} from 'preact/hooks';
import {FixtureApp as App,useFixtureStores,type FixtureProps as AppProps} from '../stores/fixtures';
import type {CatalogRevision} from '../services/contracts';
import CameraManagement from '../components/camera-management';
import Host from './use-management';
import {CREDENTIAL_RECOVERY_KEY,RECOVERY_STORAGE_KEY} from '../services/management-storage';
// The camera page and its sections load on first use; loaded here, they open
// within a test's wait.
import '../screens/camera/camera-page';
import '../components/camera-sections';
const api=vi.hoisted(()=>({capabilities:vi.fn(async()=>({can_manage_cameras:false,recovery_scope:'scope',runtime_epoch:'epoch'})),reconnect:vi.fn(async()=>({affected:[],closed_sessions:[]})),viewers:vi.fn(async(_id:string):Promise<number|undefined>=>undefined),
 settings:vi.fn(async(id:string)=>({camera_id:id,name:'Saved',endpoint:'rtsp://saved.local/live',dial_address:'192.0.2.5:554',authentication:'credentials',catalog_revision:{runtime_epoch:'epoch',generation:1}}))}));
const operation=vi.hoisted(()=>vi.fn(async(..._args:unknown[]):Promise<unknown>=>({state:'not_found'})));
const draft=vi.hoisted(()=>vi.fn());
const movement=vi.hoisted(()=>({settings:vi.fn(),create:vi.fn(),check:vi.fn(),cancel:vi.fn(async()=>{})}));
vi.mock('../services/management-api',async original=>({...await original<object>(),ManagementClient:class{capabilities=api.capabilities;reconnect=api.reconnect;viewers=api.viewers;settings=api.settings;operation=operation;draft=draft;movementSettings=movement.settings;createMovement=movement.create;checkMovement=movement.check;cancelMovement=movement.cancel}}));
afterEach(()=>{cleanup();sessionStorage.clear();vi.clearAllMocks()});
const ref={camera_id:'saved',stream_id:'default'};
const refresh=vi.fn(async()=>({runtime_epoch:'epoch',generation:1}));
// The host as the page mounts it, over fixture stores holding `viewer`; what
// it publishes reaches `onChange`.
function ManagementHost({viewer,refresh,recovered,onChange}:{viewer:AppProps;refresh(minimum?:CatalogRevision):Promise<CatalogRevision|undefined>;recovered():Promise<void>;onChange(props:Partial<AppProps>):void}){
 useFixtureStores({...viewer,refreshCatalog:refresh,onRecovered:recovered,onManagement:onChange});
 return <Host/>;
}

it.each(['create','save','legacy save'] as const)('restores the right onboarding steps after a %s reload',async stage=>{
 const expires=Date.now()+60000, kind=stage==='create'?'create':'save';
 const catalog_revision={runtime_epoch:'epoch',generation:2};
 api.capabilities.mockResolvedValueOnce({can_manage_cameras:true,recovery_scope:'scope',runtime_epoch:'epoch'});
 operation.mockResolvedValueOnce(kind==='save'?{state:'succeeded',saved:{camera_id:'saved',catalog_revision}}:{state:'succeeded',draft_id:'draft'});
 if(kind==='create')draft.mockResolvedValueOnce({id:'draft',candidate_id:'saved',revision:1,expires_at:new Date(expires).toISOString(),
  state:'ready',authentication:'credentials',credentials_present:true,name:'Porch',endpoint:'rtsp://porch.local/stream2',warnings:[]});
 sessionStorage.setItem(RECOVERY_STORAGE_KEY,JSON.stringify({scope:'scope',epoch:'epoch',key:'original',kind,expires,draft:'draft',candidate:'saved',
  ...(stage==='legacy save'?{}:{setupPreset:'tapo-c260'})}));
 function Bound(){
  const[props,set]=useState<Partial<AppProps>>({});
  return <><ManagementHost viewer={{catalog:{cameras:[]}}} refresh={refresh} recovered={async()=>{}} onChange={set}/>
   {props.management&&<CameraManagement {...props.management}/>}</>;
 }
 render(<Bound/>);
 if(kind==='create'){
  fireEvent.click(await screen.findByRole('button',{name:'Edit details'}));
  expect((screen.getByLabelText('Camera IP address or hostname') as HTMLInputElement).value).toBe('porch.local');
  expect((screen.getByLabelText('Stream quality') as HTMLSelectElement).value).toBe('stream2');
  expect((screen.getByLabelText('Camera Account password') as HTMLInputElement).value).toBe('');
 }else{
  await screen.findByRole('button',{name:'Watch now'});
  expect(Boolean(screen.queryByRole('button',{name:'Set up pan and tilt'}))).toBe(stage==='save');
 }
 expect(operation).toHaveBeenCalledOnce();
});
it('opens startup movement recovery for an operator with management disabled',async()=>{
 const revision={runtime_epoch:'epoch',generation:1};
 const info={read_only:true,enabled:true,can_reuse_sign_in:false,invert_pan:false,catalog_revision:revision};
 movement.settings.mockResolvedValueOnce({...info,state:'temporarily_unavailable'}).mockResolvedValueOnce({...info,state:'verified'});
 movement.create.mockResolvedValueOnce({id:'draft',revision:1,read_only:true});
 movement.check.mockResolvedValueOnce({id:'draft',revision:2,read_only:true,checked:true});
 const viewer:AppProps={catalog:{cameras:[
  {id:'saved',name:'Startup camera',availability:'idle',can_configure_movement:true,streams:[{id:'default',name:'Default',capabilities:{video:true,audio:false}}]},
  {id:'other',name:'Other camera',availability:'idle',streams:[{id:'default',name:'Default',capabilities:{video:true,audio:false}}]},
 ]},initialSelection:ref};
 function Bound(){
  const[props,set]=useState<Partial<AppProps>>({});
  return <><ManagementHost viewer={viewer} refresh={refresh} recovered={async()=>{}} onChange={set}/><App {...viewer} {...props}/></>;
 }
 render(<Bound/>);
 // The camera's menu in the panel opens its page, whose Pan & tilt tab holds
 // the movement setup; without management there is no Connection tab.
 fireEvent.click(await screen.findByRole('button',{name:'Startup camera actions'}));
 fireEvent.click(await screen.findByRole('menuitem',{name:'Settings'}));
 fireEvent.click(await screen.findByRole('link',{name:'Pan & tilt'}));
 expect(location.pathname).toBe('/cameras/saved/pan-tilt');
 expect(screen.getAllByRole('link',{name:/^(Overview|Connection|Pan & tilt)$/}).map(tab=>tab.textContent)).toEqual(['Overview','Pan & tilt']);
 fireEvent.click(await screen.findByRole('button',{name:'Open movement setup'}));
 expect(await screen.findByText('Temporarily unavailable')).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:'Check pan and tilt'}));
 await screen.findByRole('button',{name:'Test move'});
 expect((await screen.findByText('Verified')).parentElement!.textContent).toBe('Verified · Enabled');
 expect(refresh).toHaveBeenCalledWith(revision);
 expect(movement.check).toHaveBeenCalledWith('saved','draft',expect.objectContaining({expected_revision:1}));
 expect(api.settings).not.toHaveBeenCalled();
});
it('binds reconnect on an initially faulted stream when management is disabled',async()=>{
 const recovered=vi.fn(async()=>{});
 const viewer={catalog:{cameras:[{id:'saved',name:'Saved',availability:'failed',streams:[{id:'default',name:'Default',capabilities:{video:true,audio:false},can_reconnect:true,recovery_required:true}]}]},viewer:{selection:ref,presentation:{state:"failed"}}} as AppProps;
 // The page asks; the host shows its own confirmation.
 function Bound(){const[props,set]=useState<Partial<AppProps>>({});return <><ManagementHost viewer={viewer} refresh={refresh} recovered={recovered} onChange={set}/>{props.onReconnect&&<button onClick={()=>props.onReconnect?.(ref)}>Reconnect</button>}</>}
 render(<Bound/>);await waitFor(()=>expect(api.capabilities).toHaveBeenCalled());
 fireEvent.click(await screen.findByRole('button',{name:'Reconnect'}));
 expect(await screen.findByRole('dialog',{name:'Reconnect Saved?'})).toBeTruthy();expect(api.reconnect).not.toHaveBeenCalled();
 fireEvent.click(screen.getByRole('button',{name:'Reconnect camera'}));
 await waitFor(()=>expect(api.reconnect).toHaveBeenCalledOnce());expect(api.reconnect).toHaveBeenCalledWith(ref,expect.objectContaining({runtime_epoch:'epoch'}));expect(recovered).toHaveBeenCalledOnce();
 // Once the reset is known to have happened, the confirmation closes.
 await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());
});
it('counts who watches a camera on its Connection tab, and keeps the count current',async()=>{
 // Timers run as usual, and the next count can be fetched at once.
 vi.useFakeTimers({toFake:['setTimeout','clearTimeout'],shouldAdvanceTime:true});
 try{
  api.capabilities.mockResolvedValueOnce({can_manage_cameras:true,recovery_scope:'scope',runtime_epoch:'epoch'});
  api.viewers.mockResolvedValueOnce(2).mockResolvedValue(0);
  const catalog={cameras:[{id:'saved',name:'Saved',availability:'playing' as const,can_update_credentials:true,streams:[{id:'default',name:'Default',capabilities:{video:true,audio:false}}]}]};
  const viewer:AppProps={catalog,route:'/cameras/saved/connection'};
  function Bound(){
   const[props,set]=useState<Partial<AppProps>>({});
   return <><ManagementHost viewer={viewer} refresh={refresh} recovered={vi.fn(async()=>{})} onChange={set}/><App {...viewer} {...props}/></>;
  }
  render(<Bound/>);
  const watchers=()=>document.getElementById('settings-watchers')?.textContent;
  const checkAndSave=()=>screen.getByRole('button',{name:'Check and save'}) as HTMLButtonElement;
  await waitFor(()=>expect(watchers()).toBe('2 people are watching this camera. A new address or sign-in can be saved once no one is, or after you stop everyone’s playback.'));
  // The page reads the saved address for its own camera.
  expect(api.settings).toHaveBeenCalledWith('saved');await waitFor(()=>expect((screen.getByLabelText('Address') as HTMLInputElement).value).toBe('rtsp://saved.local/live'));
  expect(api.viewers).toHaveBeenCalledWith('saved');expect(checkAndSave().disabled).toBe(true);
  // It asks again every four seconds.
  await vi.advanceTimersByTimeAsync(4000);
  await waitFor(()=>expect(watchers()).toBe('No one is watching this camera, so a new address or sign-in can be saved now.'));
  expect(api.viewers).toHaveBeenCalledTimes(2);expect(checkAndSave().disabled).toBe(false);
 }finally{vi.useRealTimers()}
});
it.each([
 ['rename',{},'/cameras/saved/connection','Name saved.'],
 ['remove',{removed:true},'/cameras/saved','Camera not available'],
])('reopens the camera page with a %s confirmed after a reload',async(kind,extra,path,text)=>{
 api.capabilities.mockResolvedValueOnce({can_manage_cameras:true,recovery_scope:'scope',runtime_epoch:'epoch'});
 operation.mockResolvedValueOnce({operation_key:'key-1',kind,state:'succeeded',runtime_epoch:'epoch',change:{camera_id:'saved',catalog_revision:{runtime_epoch:'epoch',generation:2},...extra}});
 // The change was sent before the reload; its reply never arrived.
 sessionStorage.setItem(CREDENTIAL_RECOVERY_KEY,JSON.stringify({scope:'scope',epoch:'epoch',key:'key-1',kind,expires:Date.now()+60000,candidate:'saved'}));
 const catalog={cameras:kind==='remove'?[]:[{id:'saved',name:'Saved',availability:'idle' as const,can_update_credentials:true,streams:[{id:'default',name:'Default',capabilities:{video:true,audio:false}}]}]};
 // The page reloaded where the change was made.
 const viewer:AppProps={catalog,route:'/cameras/saved'};
 function Bound(){
  const[props,set]=useState<Partial<AppProps>>({});
  return <><ManagementHost viewer={viewer} refresh={refresh} recovered={vi.fn(async()=>{})} onChange={set}/><App {...viewer} {...props}/></>;
 }
 render(<Bound/>);
 // A rename shows on the Connection tab; a removed camera is not available.
 await waitFor(()=>expect(operation).toHaveBeenCalledOnce());
 await screen.findByText(text);
 await waitFor(()=>expect(sessionStorage.getItem(CREDENTIAL_RECOVERY_KEY)).toBeNull());
 expect(location.pathname).toBe(path);expect(screen.queryByRole('dialog')).toBeNull();
 expect(operation).toHaveBeenCalledOnce();expect(operation.mock.calls[0]![0]).toBe('key-1');
});
