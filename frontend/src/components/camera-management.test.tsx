import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/preact";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { AddCameraDialog, type ManagementActions, type ManagementView } from "./camera-management";
import { CameraSectionsView, type CameraSettingsContext } from "./camera-sections";
import type { CameraTab } from "./camera-tabs";
import { CameraRecovery } from "./camera-recovery";
import { FixtureApp as App } from "../stores/fixtures";
import type { CameraSettings, DraftReview, ManagementErrorCode, TestResult } from "../services/contracts";

afterEach(cleanup);
const actions = (): ManagementActions => ({submit:vi.fn(),importFiles:vi.fn(),test:vi.fn(),cancelTest:vi.fn(),save:vi.fn(),recover:vi.fn(),cancel:vi.fn(),close:vi.fn(),watch:vi.fn(),reset:vi.fn()});
const draft: DraftReview = {id:"draft",candidate_id:"camera",revision:1,runtime_epoch:"epoch",expires_at:"2030-01-01T00:00:00Z",name:"Mac",endpoint:"rtsp://localhost:18556/macbook",authentication:"credentials",credentials_present:true,warnings:["server_relative_localhost","imported_grants_ignored","creator_only_access"],state:"ready"};
const view: ManagementView = {phase:"editing",storageReady:true};
const running: TestResult = {id:"test",attempt_key:"attempt",draft_revision:1,stage:"source_media",expires_at:draft.expires_at,source_media_observed:false,browser_frames_reported:false,cleanup:"pending"};
const failedTest = (code: ManagementErrorCode, extra: Partial<TestResult> = {}): TestResult => ({...running,stage:"failed",cleanup:"confirmed",error:{code,message:"untrusted backend detail",retryable:true},...extra});
const tested = {...draft,state:"tested" as const,test:{...running,stage:"passed" as const,source_media_observed:true,browser_frames_reported:true,cleanup:"confirmed" as const}};
const saved = {camera_id:"new",catalog_revision:{runtime_epoch:"epoch",generation:2}};
const footer = () => [...document.querySelectorAll(".management-dialog .dialog-inner > .dialog-actions button")].map(b => b.textContent);
const steps = () => [...document.querySelectorAll(".stepper li")].map(li => `${li.textContent}${li.hasAttribute("aria-current") ? " (current)" : ""}`);
// Each check's name and state as screen readers hear them, then the code a failed one shows.
const checklist = () => [...document.querySelectorAll(".check-list li")].map(li => {
 const code = li.querySelector(".check-detail")?.textContent;
 return code ? `${li.textContent!.slice(0, -code.length)} (${code})` : li.textContent;
});
const zone = () => screen.getByText(/Drop the exported/).parentElement!;
const picker = () => zone().querySelector<HTMLInputElement>("input[type=file]")!;

it("offers managers a first camera by connection type and tells viewers whom to ask", () => {
 const {rerender}=render(<App catalog={{cameras:[]}} />);
 expect(screen.getByRole("heading",{name:"No cameras yet"})).toBeTruthy();
 expect(screen.queryByRole("button",{name:"Network camera (RTSP)"})).toBeNull();expect(screen.queryByRole("button",{name:"Add Camera"})).toBeNull();
 const add=vi.fn();rerender(<App catalog={{cameras:[]}} onAddCamera={add}/>);
 expect(screen.getByRole("heading",{name:"Add your first camera"})).toBeTruthy();expect(screen.queryByText(/Ask the person who runs camstream/)).toBeNull();
 fireEvent.click(screen.getByRole("button",{name:"Add Camera"}));expect(add).toHaveBeenCalledOnce();
});
it("transfers manual credentials once and clears the input fields", async () => {
 const user=userEvent.setup();const a=actions();render(<AddCameraDialog view={view} actions={a}/>);
 expect((screen.getByRole("switch",{name:"Requires sign-in"}) as HTMLInputElement).checked).toBe(true);
 await user.type(screen.getByLabelText("Camera name"),"Mac");await user.type(screen.getByLabelText("RTSP address"),draft.endpoint);
 await user.type(screen.getByLabelText("Username"),"camera-user");await user.type(screen.getByLabelText("Password"),"PRIVATE-PASSWORD");
 await user.click(screen.getByRole("button",{name:"Continue"}));
 expect(a.submit).toHaveBeenCalledWith({name:"Mac",endpoint:draft.endpoint,authentication:"credentials",credentials:{username:"camera-user",password:"PRIVATE-PASSWORD"}});
 expect((screen.getByLabelText("Password") as HTMLInputElement).value).toBe("");
 expect((screen.getByLabelText("Username") as HTMLInputElement).value).toBe("");
});
it("asks for anonymous access only when sign-in is switched off, and says the Mac app needs it", async () => {
 const user=userEvent.setup();const a=actions();render(<AddCameraDialog view={view} actions={a}/>);
 await user.type(screen.getByLabelText("Camera name"),"Door");await user.type(screen.getByLabelText("RTSP address"),"rtsp://door.lan:554/live");
 await user.click(screen.getByRole("switch",{name:"Requires sign-in"}));
 expect(screen.queryByLabelText("Username")).toBeNull();expect(screen.queryByLabelText("Password")).toBeNull();
 expect(screen.getByText(/Camstream Mac app, which always requires sign-in/)).toBeTruthy();
 await user.click(screen.getByRole("button",{name:"Continue"}));
 expect(a.submit).toHaveBeenCalledWith({name:"Door",endpoint:"rtsp://door.lan:554/live",authentication:"anonymous"});
});
it("prepares the C260 as a normal RTSP draft and opens movement setup after save", async () => {
 const user = userEvent.setup();
 const a = {...actions(), openSettings:vi.fn()};
 const {rerender} = render(<AddCameraDialog view={view} actions={a}/>);
 await user.click(screen.getByRole("radio", {name:"TP-Link Tapo C260"}));
 await user.type(screen.getByLabelText("Camera name"), "Porch");
 const host=screen.getByLabelText("Camera IP address or hostname");
 await user.type(host, "tapo.local/stream1");
 await user.selectOptions(screen.getByLabelText("Stream quality"), "stream2");
 await user.type(screen.getByLabelText("Camera Account username"), "local-user");
 await user.type(screen.getByLabelText("Camera Account password"), "local-password");
 await user.click(screen.getByRole("button", {name:"Continue"}));
 expect(screen.getByRole("alert").textContent).toBe("Enter the camera’s IP address or hostname.");
 expect(a.submit).not.toHaveBeenCalled();
 await user.clear(host);
 await user.type(host, "tapo.local");
 await user.click(screen.getByRole("button", {name:"Continue"}));
 expect(a.submit).toHaveBeenCalledWith({name:"Porch",endpoint:"rtsp://tapo.local/stream2",authentication:"credentials",
  credentials:{username:"local-user",password:"local-password"}}, "tapo-c260");
 expect((screen.getByLabelText("Camera Account password") as HTMLInputElement).value).toBe("");
 rerender(<AddCameraDialog view={{...view,phase:"saved",saved:{camera_id:"porch",catalog_revision:{runtime_epoch:"epoch",generation:2}}}} actions={a}/>);
 await user.click(screen.getByRole("button", {name:"Set up pan and tilt"}));
 expect(a.openSettings).toHaveBeenCalledWith("porch", true);
});
it("notes localhost only for a local address and checks the address once the field is left", async () => {
 const user=userEvent.setup();render(<AddCameraDialog view={view} actions={actions()}/>);
 const address=screen.getByLabelText("RTSP address");const local=()=>screen.queryByText(/^Localhost is the server’s own machine/);
 await user.type(address,"rtsp://user:secret@door.lan/live");expect(address.getAttribute("aria-invalid")).toBeNull();
 await user.tab();expect(address.getAttribute("aria-invalid")).toBe("true");
 expect(screen.getByText("Use rtsp://host:port/path, without a username or password.")).toBeTruthy();
 await user.clear(address);await user.type(address,"rtsp://door.lan:554/live");
 expect(address.getAttribute("aria-invalid")).toBeNull();expect(local()).toBeNull();
 for(const host of ["localhost:18556","127.0.0.1:8554","[[::1]"]){await user.clear(address);await user.type(address,`rtsp://${host}/cam`);expect(local(),host).toBeTruthy();}
});
it("starts the check after Continue, never for a restored draft or an import", async () => {
 const user=userEvent.setup();const a=actions();const {rerender}=render(<AddCameraDialog view={view} actions={a}/>);
 await user.type(screen.getByLabelText("Camera name"),"Mac");await user.type(screen.getByLabelText("RTSP address"),draft.endpoint);
 await user.type(screen.getByLabelText("Username"),"user");await user.type(screen.getByLabelText("Password"),"secret");
 await user.click(screen.getByRole("button",{name:"Continue"}));
 rerender(<AddCameraDialog view={{...view,busy:true,unresolved:true}} actions={a}/>);expect(a.test).not.toHaveBeenCalled();
 rerender(<AddCameraDialog view={{...view,phase:"review",draft}} actions={a}/>);
 await waitFor(()=>expect(a.test).toHaveBeenCalledWith(screen.getByLabelText("Camera preview")));
 rerender(<AddCameraDialog view={{...view,phase:"review",draft,test:failedTest("camera_unreachable")}} actions={a}/>);
 expect(a.test).toHaveBeenCalledOnce();cleanup();
 const restored=actions();render(<AddCameraDialog view={{...view,phase:"review",draft}} actions={restored}/>);
 expect(screen.getByRole("button",{name:"Check connection"})).toBeTruthy();expect(restored.test).not.toHaveBeenCalled();cleanup();
 const imported=actions();const yaml=new File(["camera data"],"camstream-camera.yaml"),env=new File(["user"],"camstream-camera.env");
 const second=render(<AddCameraDialog view={view} actions={imported} mode="import"/>);
 fireEvent.drop(zone(),{dataTransfer:{files:[yaml,env]}});await user.click(screen.getByRole("button",{name:"Continue"}));
 expect(imported.importFiles).toHaveBeenCalledWith(yaml,env);
 second.rerender(<AddCameraDialog view={{...view,phase:"review",draft}} actions={imported} mode="import"/>);
 await waitFor(()=>expect(screen.getByRole("button",{name:"Check connection"})).toBeTruthy());expect(imported.test).not.toHaveBeenCalled();
});
it("walks Connect, Check and Save and summarises the camera, including its selected address", () => {
 const a=actions();const {rerender}=render(<AddCameraDialog view={view} actions={a}/>);
 expect(steps()).toEqual(["Connect (current)","Check","Save"]);
 rerender(<AddCameraDialog view={{...view,phase:"review",draft}} actions={a}/>);expect(steps()).toEqual(["Connect (done)","Check (current)","Save"]);
 expect(screen.queryByLabelText("Password")).toBeNull();
 const pending={...tested,dial_address:"192.168.1.20:18556",test:{...tested.test,cleanup:"pending" as const}};
 rerender(<AddCameraDialog view={{...view,phase:"review",draft:pending,test:pending.test}} actions={a}/>);
 expect(steps()).toEqual(["Connect (done)","Check (done)","Save (current)"]);
 expect((screen.getByRole("button",{name:"Save camera"}) as HTMLButtonElement).disabled).toBe(true);
 const summary=within(screen.getByRole("region",{name:"Camera summary"}));
 expect(summary.getByRole("heading",{name:"Mac"})).toBeTruthy();
 expect([...document.querySelectorAll(".management-review dt")].map(dt=>`${dt.textContent}: ${dt.nextElementSibling?.textContent}`)).toEqual([
  `Address: ${draft.endpoint}`,"Connects to: 192.168.1.20:18556","Sign-in: Username and password (hidden)","Video: Default stream, no audio","Visible to: Only you"]);
 expect(summary.getAllByRole("listitem").map(li=>li.textContent)).toEqual([expect.stringMatching(/^Localhost is the server’s own machine/),"Sharing settings in the file are not imported."]);
 rerender(<AddCameraDialog view={{...view,phase:"review",draft:{...pending,test:tested.test}}} actions={a}/>);
 expect(screen.getByRole("status").textContent).toBe("Connection works. Ready to save.");
 fireEvent.click(screen.getByRole("button",{name:"Save camera"}));expect(a.save).toHaveBeenCalledOnce();
});
it("shows the check's progress, with Stop check, and Play preview once video arrives", () => {
 const a=actions();const checking={...view,phase:"testing" as const,draft:{...draft,state:"testing" as const}};
 const {rerender}=render(<AddCameraDialog view={{...checking,test:running}} actions={a}/>);
 expect(checklist()).toEqual(["Reaching the camera: checking","Receiving video: waiting","Playing in this browser: waiting"]);
 expect(screen.getByRole("status").textContent).toBe("Checking the connection…");
 expect(footer()).toEqual(["Stop check","Edit details","Cancel"]);expect((screen.getByRole("button",{name:"Edit details"}) as HTMLButtonElement).disabled).toBe(true);
 fireEvent.click(screen.getByRole("button",{name:"Stop check"}));expect(a.cancelTest).toHaveBeenCalledOnce();
 rerender(<AddCameraDialog view={{...checking,test:{...running,stage:"browser_playback",source_media_observed:true}}} actions={a}/>);
 expect(checklist()).toEqual(["Reaching the camera: done","Receiving video: done","Playing in this browser: checking"]);
 expect(footer()).toEqual(["Stop check","Play preview","Edit details","Cancel"]);
 rerender(<AddCameraDialog view={{...view,phase:"review",draft,test:{...running,stage:"canceled",cleanup:"confirmed"}}} actions={a}/>);
 expect(screen.getByText("The check stopped before it finished.")).toBeTruthy();expect(footer()[0]).toBe("Check again");
});
it("names the failed stage with its code, offers Check again and Edit details, and keeps the code under Details", async () => {
 const user=userEvent.setup();const a=actions();const anonymous={...draft,authentication:"anonymous" as const,credentials_present:false};
 const {rerender}=render(<AddCameraDialog view={{...view,phase:"review",draft:anonymous,test:failedTest("source_unavailable")}} actions={a}/>);
 expect(checklist()).toEqual(["Reaching the camera: waiting","Receiving video: failed (source_unavailable)","Playing in this browser: waiting"]);
 expect(screen.getByRole("alert").textContent).toMatch(/username and password are right/);expect(screen.getByRole("alert").textContent).not.toMatch(/rejected/);
 expect(screen.queryByText(/untrusted backend detail/)).toBeNull();
 expect(screen.getAllByText("source_unavailable").map(code => code.closest("details, li")?.tagName)).toEqual(["LI","DETAILS"]);
 expect(document.querySelector(".management-preview details summary")?.textContent).toBe("Details");
 expect(screen.queryByText("Not required")).toBeNull();expect(screen.getByText("Not provided (anonymous access)")).toBeTruthy();
 expect(screen.getByText(/The Camstream Mac app always requires it/)).toBeTruthy();
 expect(footer()).toEqual(["Check again","Edit details","Cancel"]);
 fireEvent.click(screen.getByRole("button",{name:"Check again"}));expect(a.test).toHaveBeenCalledWith(screen.getByLabelText("Camera preview"));
 rerender(<AddCameraDialog view={{...view,phase:"review",draft,test:failedTest("authentication_failed")}} actions={a}/>);
 expect(checklist()[0]).toBe("Reaching the camera: failed (authentication_failed)");expect(screen.getByRole("alert").textContent).toMatch(/rejected the username or password/);
 rerender(<AddCameraDialog view={{...view,phase:"review",draft,test:failedTest("media_connection_failed",{source_media_observed:true})}} actions={a}/>);
 expect(checklist()).toEqual(["Reaching the camera: done","Receiving video: done","Playing in this browser: failed (media_connection_failed)"]);
 expect(screen.getByRole("alert").textContent).toContain("WebRTC media address and ports");
 await user.click(screen.getByRole("button",{name:"Edit details"}));
 expect(steps()[0]).toBe("Connect (current)");expect((screen.getByLabelText("RTSP address") as HTMLInputElement).value).toBe(draft.endpoint);
 await waitFor(()=>expect(document.activeElement).toBe(screen.getByLabelText("Camera name")));
 expect(footer()).toEqual(["Update details","Back","Cancel"]);
 await user.click(screen.getByRole("button",{name:"Back"}));expect(steps()[1]).toBe("Check (current)");
});
it("distinguishes check timeouts from an expired pass, which returns to Check", () => {
 const timeout=failedTest("test_expired",{source_media_observed:true});
 const {rerender}=render(<AddCameraDialog view={{...view,phase:"review",draft,test:timeout}} actions={actions()}/>);
 expect(screen.getByRole("alert").textContent).toMatch(/video reached the server, but this browser didn’t play it/);
 expect(screen.getByRole("alert").textContent).toContain("--media-address");
 rerender(<AddCameraDialog view={{...view,phase:"review",draft,test:{...timeout,source_media_observed:false}}} actions={actions()}/>);
 expect(screen.getByRole("alert").textContent).toMatch(/timed out before the camera sent video/);expect(screen.getByRole("alert").textContent).not.toContain("Firefox");
 rerender(<AddCameraDialog view={{...view,phase:"review",draft,test:{...timeout,browser_frames_reported:true}}} actions={actions()}/>);
 expect(screen.getByRole("alert").textContent).toBe("Check this camera again before saving.");expect(screen.queryByText(/untrusted backend detail/)).toBeNull();
 rerender(<AddCameraDialog view={{...view,phase:"review",draft:tested,test:tested.test,error:"test_expired"}} actions={actions()}/>);
 expect(steps()).toEqual(["Connect (done)","Check (current)","Save"]);expect(screen.queryByRole("button",{name:"Save camera"})).toBeNull();
 expect(footer()).toEqual(["Check again","Edit details","Cancel"]);
});
it("locks changes without site storage, and replaces the steps while an outcome is unknown", () => {
 const a=actions();const {rerender}=render(<AddCameraDialog view={{...view,storageReady:false}} actions={a}/>);
 expect(screen.getByRole("alert").textContent).toMatch(/Allow site storage/);
 expect((screen.getByRole("button",{name:"Continue"}) as HTMLButtonElement).disabled).toBe(true);expect(screen.getByLabelText("Camera name").closest("fieldset")?.disabled).toBe(true);
 rerender(<AddCameraDialog view={{...view,phase:"recovering",busy:true,unresolved:true,checkingSave:true}} actions={a}/>);
 expect(screen.getByRole("status").textContent).toBe("Checking whether your camera was saved…");expect(footer()).toEqual([]);
 rerender(<AddCameraDialog view={{...view,phase:"recovering",draft,unresolved:true,error:"save_outcome_unknown",canRetrySave:true}} actions={a}/>);
 expect(screen.queryByRole("list",{name:"Steps"})).toBeNull();expect(screen.queryByRole("region",{name:"Camera summary"})).toBeNull();
 expect(screen.getByRole("alert").textContent).toBe("Your camera may already be saved. Check again before making changes.");
 expect(footer()).toEqual(["Check again","Try saving again"]);
 fireEvent.click(screen.getByRole("button",{name:"Check again"}));expect(a.recover).toHaveBeenCalledOnce();
 // A lookup after a change in this dialog keeps the steps, locked.
 rerender(<AddCameraDialog view={{...view,phase:"recovering",draft,busy:true,unresolved:true}} actions={a}/>);
 expect(screen.getByRole("status").textContent).toBe("Checking your last change…");expect(screen.getByRole("list",{name:"Steps"})).toBeTruthy();
 expect((screen.getByRole("button",{name:"Check connection"}) as HTMLButtonElement).disabled).toBe(true);
});
it("offers a terminal message and close for an expired save", () => {
 const a=actions();
 render(<AddCameraDialog view={{...view,phase:"canceled",error:"receipt_expired"}} actions={a}/>);
 expect(screen.getByRole("heading",{name:"Camera save"})).toBeTruthy();expect(screen.getByRole("alert").textContent).toMatch(/can’t be confirmed anymore/);
 expect(footer()).toEqual(["Close"]);
 fireEvent.click(screen.getByRole("button",{name:"Close"}));
 expect(a.close).toHaveBeenCalledOnce();
});
it("recognises dropped or chosen export files, checks each one and clears them after import", async () => {
 const user=userEvent.setup();const a=actions();render(<AddCameraDialog view={view} actions={a}/>);
 await user.click(screen.getByRole("radio",{name:"Camstream Mac app"}));
 expect(screen.getByText(/Connection Details → Export Connection Files → Show Files in Finder/).closest("details")?.querySelector("summary")?.textContent).toBe("Where do I find these?");
 await user.click(screen.getByRole("button",{name:"Continue"}));
 expect(screen.getByRole("alert").textContent).toBe("Add the exported .yaml file.");expect(a.importFiles).not.toHaveBeenCalled();
 fireEvent.change(picker(),{target:{files:[new File(["x".repeat(40000)],"large.yaml")]}});
 expect(screen.getByRole("alert").textContent).toBe("large.yaml is too large for a Camstream export.");
 fireEvent.change(picker(),{target:{files:[new File(["notes"],"notes.txt")]}});
 expect(screen.getByRole("alert").textContent).toBe("notes.txt is not a Camstream export file.");
 const yaml=new File(["camera data"],"camstream-camera.yaml",{type:"text/yaml"});
 fireEvent.drop(zone(),{dataTransfer:{files:[yaml]}});
 expect(screen.getByText("camstream-camera.yaml · connection")).toBeTruthy();expect(screen.queryByRole("alert")).toBeNull();
 expect(screen.getByText(/Without the .env file, you’ll enter the username and password next/)).toBeTruthy();
 const env=new File(["user"],"camstream-camera.env");fireEvent.change(picker(),{target:{files:[env]}});
 expect(screen.getByText("camstream-camera.env · sign-in")).toBeTruthy();
 await user.click(screen.getByRole("button",{name:"Continue"}));
 expect(a.importFiles).toHaveBeenCalledWith(yaml,env);expect(screen.queryByText(/· connection/)).toBeNull();
});
it("Watch is explicit and source reconnect requires impact confirmation", async () => {
 const a=actions();const {unmount}=render(<AddCameraDialog view={{...view,phase:"saved",saved}} actions={a}/>);
 expect(screen.getByRole("heading",{name:"Camera saved"})).toBeTruthy();
 expect(a.watch).not.toHaveBeenCalled();fireEvent.click(screen.getByRole("button",{name:"Watch now"}));expect(a.watch).toHaveBeenCalledWith("new");
 fireEvent.click(screen.getByRole("button",{name:"Add another"}));expect(a.reset).toHaveBeenCalledOnce();unmount();
 const confirm=vi.fn(),check=vi.fn(),close=vi.fn();
 const recovery=(unresolved:boolean)=><CameraRecovery name="Room 1" busy={false} unresolved={unresolved} disabled={false} onConfirm={confirm} onCheck={check} onClose={close}/>;
 // It opens as it is shown and says what stops before anything happens.
 const {rerender}=render(recovery(false));await waitFor(()=>expect(screen.getByRole("dialog",{name:"Reconnect Room 1?"})).toBeTruthy());
 expect(confirm).not.toHaveBeenCalled();expect(screen.getByText(/This stops all viewers/)).toBeTruthy();
 fireEvent.click(screen.getByRole("button",{name:"Reconnect camera"}));expect(confirm).toHaveBeenCalledOnce();
 // A reset whose outcome is unknown is checked, never started again.
 rerender(recovery(true));fireEvent.click(screen.getByRole("button",{name:"Check again"}));
 expect(check).toHaveBeenCalledOnce();expect(confirm).toHaveBeenCalledOnce();
 fireEvent.click(screen.getByRole("button",{name:"Close"}));expect(close).toHaveBeenCalledOnce();
});
const room1={id:"room1",name:"Room 1",availability:"playing" as const,can_update_credentials:true,streams:[{id:"default",name:"Default",capabilities:{video:true,audio:true}},{id:"compact",name:"Compact",capabilities:{video:true,audio:false}}]};
const target={id:"room1",name:"Room 1"};
// A sign-in draft keeps the saved address, so it names none.
const update={...draft,candidate_id:"room1",name:"Room 1",endpoint:"",credential_update:true};
const roomSettings:CameraSettings={camera_id:"room1",name:"Room 1",endpoint:"rtsp://room1.local:554/live",dial_address:"192.0.2.10:554",authentication:"credentials",catalog_revision:{runtime_epoch:"epoch",generation:1}};
const watchers=()=>document.getElementById("settings-watchers")!.textContent;
const checkAndSave=()=>screen.getByRole("button",{name:"Check and save"}) as HTMLButtonElement;
const section=(name:string)=>within(screen.getByRole("region",{name}));
const connection=()=>section("Connection").getAllByRole("button").map(b=>b.textContent);
const facts=()=>[...document.querySelectorAll(".drawer-facts div")].map(d=>d.textContent);
const described=(control:Element)=>(control.getAttribute("aria-describedby")??"").split(" ").filter(Boolean).map(id=>document.getElementById(id)?.textContent);
// The buttons of a change whose outcome is unknown, above every tab.
const stuck=()=>[...document.querySelectorAll(".camera-body > .drawer-row button")].map(b=>b.textContent);
// A camera page's sections for Room 1 at a tab, Connection unless another is named.
const page=(v:Partial<ManagementView>,a:ManagementActions,settings:CameraSettingsContext,tab:CameraTab="camera_connection")=>
 <CameraSectionsView tab={tab} view={{...view,credentialTarget:target,...v}} actions={a} settings={settings}/>;
it("says on Connection who must stop watching before a new address or sign-in is saved", async () => {
 const user=userEvent.setup();const a={...actions(),checkAndSave:vi.fn()};const reconnect=vi.fn();
 const {rerender}=render(page({},a,{camera:room1}));
 expect(screen.queryByRole("switch")).toBeNull();expect(document.querySelector(".stepper")).toBeNull();
 // Until the server counts, the tab states the rule.
 expect(watchers()).toBe("A new address or sign-in can be saved only while no one is watching this camera, in any browser.");
 rerender(page({},a,{camera:room1,viewers:3}));
 expect(watchers()).toBe("3 people are watching this camera. A new address or sign-in can be saved once no one is, or after you stop everyone’s playback.");
 expect(checkAndSave().getAttribute("aria-describedby")).toBe("settings-watchers");expect(checkAndSave().disabled).toBe(true);
 // The page plays nothing, so a single viewer is someone else, stopped only with everyone.
 rerender(page({},a,{camera:room1,viewers:1}));
 expect(watchers()).toBe("1 person is watching this camera. A new address or sign-in can be saved once no one is, or after you stop everyone’s playback.");
 expect(screen.getByRole("button",{name:"Stop everyone’s playback…"})).toBeTruthy();expect(checkAndSave().disabled).toBe(true);
 rerender(page({},a,{camera:room1,viewers:0,reconnect}));
 expect(watchers()).toBe("No one is watching this camera, so a new address or sign-in can be saved now.");expect(checkAndSave().disabled).toBe(false);
 expect(screen.queryByRole("button",{name:"Stop everyone’s playback…"})).toBeNull();
 // One press checks and saves what was typed, and clears the fields.
 expect(screen.getByLabelText("New password").hasAttribute("required")).toBe(true);
 await user.type(screen.getByLabelText("New password"),"PRIVATE-PASSWORD");await user.click(checkAndSave());
 expect(a.checkAndSave).toHaveBeenCalledOnce();expect(a.checkAndSave).toHaveBeenCalledWith(expect.any(HTMLVideoElement),{username:"",password:"PRIVATE-PASSWORD"},"",false);
 expect((screen.getByLabelText("New password") as HTMLInputElement).value).toBe("");
 // Overview describes the camera; Reconnect shows only when its source needs it.
 rerender(page({},a,{camera:room1,viewers:0,reconnect},"camera"));
 expect(facts()).toEqual(["StatusLive","StreamsDefault, Compact","MediaVideo + audio, Video only"]);
 fireEvent.click(screen.getByRole("button",{name:"Reconnect"}));expect(reconnect).toHaveBeenCalledOnce();
 expect(screen.queryByLabelText("New password")?.closest("[hidden]")).toBeTruthy();
});
it("shows the Connection tab's check, a refused change, an unknown outcome and the saved sign-in", () => {
 const a={...actions(),checkAndSave:vi.fn(),abandon:vi.fn(),retrySave:vi.fn()};
 const drawer=(v:Partial<ManagementView>)=>page(v,a,{camera:room1,viewers:0});
 const {rerender}=render(drawer({phase:"testing",draft:{...update,state:"testing"},test:running}));
 expect(checklist()).toEqual(["Reaching the camera: checking","Receiving video: waiting","Playing in this browser: waiting"]);
 expect(screen.getByText("Checking the connection…")).toBeTruthy();expect(connection()).toEqual(["Checking…","Stop check"]);expect(stuck()).toEqual([]);
 expect((screen.getByRole("button",{name:"Checking…"}) as HTMLButtonElement).disabled).toBe(true);
 rerender(drawer({phase:"testing",draft:{...update,state:"testing"},test:{...running,stage:"browser_playback",source_media_observed:true}}));
 expect(connection()).toEqual(["Checking…","Stop check","Play preview"]);
 fireEvent.click(screen.getByRole("button",{name:"Stop check"}));expect(a.cancelTest).toHaveBeenCalledOnce();
 // The server refuses while anyone watches; the password entered before can be checked again.
 rerender(drawer({phase:"review",draft:{...update,state:"ready"},error:"camera_busy"}));
 expect(screen.getByRole("alert").textContent).toBe("Someone is watching this camera, or another change to it is running. Wait until it’s free, or stop everyone’s playback.");
 const password=screen.getByLabelText("New password");expect(password.hasAttribute("required")).toBe(false);
 expect(document.getElementById(password.getAttribute("aria-describedby")!)?.textContent).toBe("Leave blank to check the password you entered again.");
 rerender(drawer({phase:"recovering",draft:update,unresolved:true,error:"save_outcome_unknown",canRetrySave:true,canAbandon:true}));
 expect(screen.queryByLabelText("New password")).toBeNull();expect(stuck()).toEqual(["Check again","Try saving again","Discard changes"]);
 rerender(drawer({credentialTarget:undefined,phase:"saved",draft:{...update,state:"tested"},saved:{...saved,camera_id:"room1",credentials_updated:true}}));
 expect(screen.getByRole("status").textContent).toBe("The camera now uses the new sign-in.");expect(connection()).toEqual(["Watch now","Done"]);
 // Focus moves on to the next step.
 expect(document.activeElement).toBe(screen.getByRole("button",{name:"Watch now"}));
 // Restored without its draft, the saved change is named generally.
 rerender(drawer({credentialTarget:undefined,phase:"saved",saved:{...saved,camera_id:"room1",credentials_updated:true}}));
 expect(screen.getByRole("status").textContent).toBe("The camera now uses the new settings.");
 fireEvent.click(screen.getByRole("button",{name:"Watch now"}));expect(a.watch).toHaveBeenCalledWith("room1");
 // Done shows the camera's settings again.
 fireEvent.click(screen.getByRole("button",{name:"Done"}));expect(a.close).toHaveBeenCalledOnce();
});
// Each button takes a kind from ui/button.css, or a role class from styles.css,
// so none falls back to the browser's own look.
const KIND = /^(?:btn|stage)-(?:primary|secondary|ghost|danger)$/;
const ROLE = ["overlay-cameras","menu-item","nav-add","nav-help"];
const styled = (b: Element) => (b.classList.contains("btn") && [...b.classList].some(c => KIND.test(c))) || ROLE.some(c => b.classList.contains(c));
const unstyled = () => [...document.querySelectorAll("button")].filter(b => !styled(b)).map(b => b.textContent || b.getAttribute("aria-label"));
it("draws every management, recovery, rail and menu button in a role", async () => {
 const user=userEvent.setup();
 const views:ManagementView[]=[view,{...view,phase:"review",draft},{...view,phase:"testing",draft:{...draft,state:"testing"},test:{...running,source_media_observed:true}},
  {...view,phase:"review",draft,test:failedTest("camera_unreachable")},{...view,phase:"review",draft:tested,test:tested.test},
  {...view,phase:"recovering",draft,unresolved:true,error:"save_outcome_unknown",canRetrySave:true,canAbandon:true},{...view,phase:"saved",saved},{...view,phase:"canceled"},
  {...view,phase:"review",draft,error:"duplicate_camera",duplicateCamera:"room1"}];
 const pages:ManagementView[]=[{...view,credentialTarget:target},{...view,credentialTarget:target,phase:"testing",draft:{...update,state:"testing"},test:{...running,source_media_observed:true}},
  {...view,credentialTarget:target,phase:"recovering",draft:update,unresolved:true,error:"save_outcome_unknown",canRetrySave:true,canAbandon:true},{...view,phase:"saved",saved:{...saved,credentials_updated:true}},
  {...view,credentialTarget:target,settings:roomSettings},{...view,credentialTarget:target,settings:roomSettings,change:{camera_id:"room1",catalog_revision:roomSettings.catalog_revision,removed:true}}];
 const settings:CameraSettingsContext={camera:room1,viewers:2,reconnect:vi.fn()};
 const a={...actions(),openSettings:vi.fn(),abandon:vi.fn(),retrySave:vi.fn()};
 for(const v of views){const {unmount}=render(<AddCameraDialog view={v} actions={a}/>);expect(unstyled(),v.phase).toEqual([]);unmount();}
 // A camera page renders every tab, showing one.
 for(const v of pages){const {unmount}=render(<CameraSectionsView tab="camera" view={v} actions={a} settings={settings}/>);expect(unstyled(),v.phase).toEqual([]);unmount();}
 // The confirmations' buttons too.
 for(const [open,tab] of [["Remove camera…","camera"],["Stop everyone’s playback…","camera_connection"]] as const){
  const {unmount}=render(page({settings:roomSettings},actions(),settings,tab));
  await user.click(screen.getByRole("button",{name:open}));expect(screen.getByRole("group",{name:/\?/})).toBeTruthy();expect(unstyled(),open).toEqual([]);unmount();
 }
 render(<AddCameraDialog view={view} actions={actions()}/>);
 await user.click(screen.getByRole("radio",{name:"Camstream Mac app"}));expect(unstyled()).toEqual([]);cleanup();
 render(<App catalog={{cameras:[]}} onAddCamera={vi.fn()}/>);expect(unstyled()).toEqual([]);cleanup();
 const cameras=[{...room1,availability:"idle" as const,streams:[{id:"default",name:"Default",capabilities:{video:true,audio:false},can_reconnect:true,recovery_required:true}]}];
 render(<App catalog={{cameras}} catalogStale refreshCatalog={vi.fn(async()=>{})} onAddCamera={vi.fn()} cameraSettings={()=>vi.fn()} onReconnect={vi.fn()}/>);
 expect(within(screen.getByRole("banner")).getAllByRole("button").map(b=>b.textContent)).toEqual(["Reconnect"]);
 await user.click(screen.getByRole("button",{name:"Room 1 actions"}));
 expect(screen.getAllByRole("menuitem").map(item=>item.textContent)).toEqual(["Settings","Reconnect","Copy link"]);
 expect(unstyled()).toEqual([]);cleanup();
 render(<CameraRecovery name="Room 1" busy={false} unresolved={false} disabled={false} onConfirm={vi.fn()} onCheck={vi.fn()} onClose={vi.fn()}/>);
 expect(unstyled()).toEqual([]);
});
it("closes from its icon and offers Cancel only with a draft and Close only at the end", () => {
 const a=actions();const {rerender}=render(<AddCameraDialog view={view} actions={a}/>);
 expect(screen.getByRole("button",{name:"Close Add Camera"}).querySelector("svg")).toBeTruthy();expect(footer()).toEqual(["Continue"]);
 rerender(<AddCameraDialog view={{...view,phase:"review",draft}} actions={a}/>);expect(footer()).toEqual(["Check connection","Edit details","Cancel"]);
 fireEvent.click(screen.getByRole("button",{name:"Cancel"}));expect(a.cancel).toHaveBeenCalledOnce();
 rerender(<AddCameraDialog view={{...view,phase:"review",draft:tested,test:tested.test}} actions={a}/>);expect(footer()).toEqual(["Save camera","Edit details","Cancel"]);
 rerender(<AddCameraDialog view={{...view,phase:"recovering",draft,unresolved:true,error:"save_outcome_unknown",canAbandon:true}} actions={a}/>);expect(footer()).toEqual(["Check again","Discard changes"]);
 rerender(<AddCameraDialog view={{...view,phase:"canceled"}} actions={a}/>);expect(footer()).toEqual(["Close"]);
 rerender(<AddCameraDialog view={{...view,phase:"saved",saved}} actions={a}/>);expect(footer()).toEqual(["Watch now","Add another","Close"]);
 fireEvent.click(screen.getByRole("button",{name:"Close Add Camera"}));expect(a.close).toHaveBeenCalledOnce();
});
it("links each hint and file error to its control", async () => {
 const user=userEvent.setup();const {unmount}=render(<AddCameraDialog view={view} actions={actions()}/>);
 const notes=(control:Element)=>(control.getAttribute("aria-describedby")??"").split(" ").filter(Boolean).map(id=>document.getElementById(id)?.textContent);
 const address="An address the server can reach, without a username or password.";
 expect(notes(screen.getByLabelText("RTSP address"))).toEqual([address]);
 await user.type(screen.getByLabelText("RTSP address"),draft.endpoint);
 expect(notes(screen.getByLabelText("RTSP address"))).toEqual([address,expect.stringMatching(/^Localhost is the server’s own machine/)]);
 expect(notes(screen.getByLabelText("Password"))).toEqual(["For the Camstream Mac app, both are in its private .env file."]);
 const toggle=screen.getByRole("switch",{name:"Requires sign-in"});expect(notes(toggle)).toEqual([]);
 await user.click(toggle);expect(notes(toggle)).toEqual(["Leave this on for the Camstream Mac app, which always requires sign-in."]);
 await user.click(screen.getByRole("radio",{name:"Camstream Mac app"}));
 const choose=screen.getByRole("button",{name:"Choose files"});expect(notes(choose)).toEqual(["Sharing settings in the file are not imported."]);
 fireEvent.change(picker(),{target:{files:[new File(["x".repeat(9000)],"large.env")]}});
 expect(notes(choose)).toEqual(["Sharing settings in the file are not imported.","large.env is too large for a Camstream export."]);unmount();
 render(<AddCameraDialog view={{...view,phase:"review",draft}} actions={actions()}/>);
 await user.click(screen.getByRole("button",{name:"Edit details"}));
 for(const label of ["Username","Password"])expect(notes(screen.getByLabelText(label))).toEqual(["Leave both blank to keep the ones already entered."]);cleanup();
 render(page({settings:roomSettings},actions(),{camera:room1}));
 expect(notes(screen.getByLabelText("Username"))).toEqual(["Leave blank to keep the saved username."]);
 expect(notes(screen.getByLabelText("Address"))).toEqual([address]);
});
it("renames a camera from its settings, and shows another manager's camera read-only", async () => {
 const user=userEvent.setup();const a={...actions(),rename:vi.fn()};
 const drawer=(v:Partial<ManagementView>,camera=room1,tab?:CameraTab)=>page(v,a,{camera,viewers:0},tab);
 const {rerender}=render(drawer({}));
 const field=()=>screen.getByRole("textbox",{name:"Name"}) as HTMLInputElement;
 const said=()=>section("Name").getByRole("status").textContent;
 // Until its settings are read, the name waits.
 expect(field().disabled).toBe(true);expect((screen.getByRole("button",{name:"Save name"}) as HTMLButtonElement).disabled).toBe(true);
 rerender(drawer({settings:roomSettings}));
 expect(field().disabled).toBe(false);expect(field().value).toBe("Room 1");expect(facts()).toContain("Connects to192.0.2.10:554");
 await user.clear(field());await user.type(field(),"Porch{Enter}");
 expect(a.rename).toHaveBeenCalledExactlyOnceWith("Porch");
 rerender(drawer({settings:roomSettings,busy:true,unresolved:true}));
 expect(said()).toBe("Saving the name…");expect(field().disabled).toBe(true);
 rerender(drawer({settings:roomSettings,change:{camera_id:"room1",catalog_revision:{runtime_epoch:"epoch",generation:2}}}));
 expect(said()).toBe("Name saved.");
 // A refusal shows beside the name.
 rerender(drawer({settings:roomSettings,error:"catalog_revision_conflict"}));
 expect(section("Name").getByRole("alert").textContent).toBe("The camera list changed. Review the details and save again.");
 expect(section("Connection").queryByRole("alert")).toBeNull();
 // Another manager's camera, or a server camera, shows its details only.
 rerender(drawer({},{...room1,can_update_credentials:false},"camera"));
 expect(screen.getByText("Only the server’s configuration, or the manager who added this camera, can change it.")).toBeTruthy();
 expect(screen.queryByRole("textbox",{name:"Name"})).toBeNull();for(const label of ["Address","New password"])expect(screen.queryByLabelText(label)).toBeNull();
 expect(screen.queryByRole("button",{name:"Remove camera…"})).toBeNull();expect(facts()).toEqual(["StatusLive","StreamsDefault, Compact","MediaVideo + audio, Video only"]);
});
it("opens removal directly for an offline YAML camera without offering connection edits", async () => {
 const user=userEvent.setup(), a={...actions(),remove:vi.fn()};
 const settings={...roomSettings,configured_in_yaml:true,active_viewers:0,endpoint:""};
 render(<CameraSectionsView tab="camera" view={{...view,credentialTarget:{...target,remove:true},settings}} actions={a}
  settings={{camera:{...room1,availability:"offline",can_update_credentials:false,can_remove:true}}}/>);
 expect(screen.getByRole("group", {name:/including after a restart/})).toBeTruthy();
 expect(screen.queryByLabelText("Address")).toBeNull();
 await user.click(screen.getByRole("button", {name:"Remove camera"}));
 expect(a.remove).toHaveBeenCalledWith(false);
});
it("changes the address beside the sign-in, and sends it only when it changed", async () => {
 const user=userEvent.setup();const a={...actions(),checkAndSave:vi.fn()};const moved="rtsp://localhost:18556/moved";
 const drawer=(v:Partial<ManagementView>={},s=roomSettings)=>page({settings:s,...v},a,{camera:room1,viewers:0});
 const {rerender}=render(drawer());
 const address=screen.getByLabelText("Address") as HTMLInputElement,password=screen.getByLabelText("New password") as HTMLInputElement;
 expect(address.value).toBe(roomSettings.endpoint);
 // The saved address alone changes nothing, so a new password is needed.
 expect(password.required).toBe(true);expect(described(password)).toEqual([]);
 await user.type(password,"PRIVATE-PASSWORD");await user.click(checkAndSave());
 expect(a.checkAndSave).toHaveBeenLastCalledWith(expect.any(HTMLVideoElement),{username:"",password:"PRIVATE-PASSWORD"},"",false);
 // A new address keeps the saved sign-in unless one is entered.
 await user.clear(address);await user.type(address,` ${moved} `);
 expect(password.required).toBe(false);expect(described(password)).toEqual(["Leave blank to keep the saved password."]);
 expect(described(address)).toEqual(["An address the server can reach, without a username or password.",expect.stringMatching(/^Localhost is the server’s own machine/)]);
 await user.click(checkAndSave());
 expect(a.checkAndSave).toHaveBeenLastCalledWith(expect.any(HTMLVideoElement),undefined,moved,false);
 // The address stays as typed; a draft for it is checked again as is.
 expect(address.value).toBe(` ${moved} `);
 rerender(drawer({phase:"review",draft:{...update,endpoint:moved,state:"ready"},error:"authentication_failed"}));
 expect(described(password)).toEqual(["Leave blank to check the password you entered again."]);
 expect(section("Connection").getByRole("alert").textContent).toBe("The camera rejected the username or password. Check them and try again.");
 rerender(drawer({phase:"saved",draft:{...update,endpoint:moved,state:"tested"},saved:{...saved,camera_id:"room1",credentials_updated:true}}));
 expect(screen.getByRole("status").textContent).toBe("The camera now uses the new address.");
 cleanup();
 // An anonymous camera keeps connecting without a sign-in.
 render(drawer({},{...roomSettings,authentication:"anonymous"}));
 expect(described(screen.getByLabelText("Username"))).toEqual(["This camera connects without a sign-in. Leave both blank to keep it that way."]);
});
it("removes a camera after a confirmation that names it and who watches", async () => {
 const user=userEvent.setup();const a={...actions(),remove:vi.fn()};
 const drawer=(v:Partial<ManagementView>,viewers=0)=>page({settings:roomSettings,...v},a,{camera:room1,viewers},"camera");
 const {rerender}=render(drawer({}));
 const ask=()=>screen.getByRole("group",{name:/^Remove Room 1\?/});
 await user.click(screen.getByRole("button",{name:"Remove camera…"}));
 expect(ask().textContent).toContain("Remove Room 1? It leaves every camera list, and its saved address and sign-in are deleted.");
 expect(document.activeElement).toBe(within(ask()).getByRole("button",{name:"Remove camera"}));
 // Cancel gives focus back to the button that asked.
 await user.click(within(ask()).getByRole("button",{name:"Cancel"}));
 expect(screen.queryByRole("group",{name:/\?/})).toBeNull();expect(document.activeElement).toBe(screen.getByRole("button",{name:"Remove camera…"}));
 // While anyone watches, it says so and stops that playback.
 rerender(drawer({},2));
 await user.click(screen.getByRole("button",{name:"Remove camera…"}));
 expect(ask().textContent).toContain("2 people are watching it, and removing it stops that playback.");
 await user.click(screen.getByRole("button",{name:"Stop playback and remove"}));
 expect(a.remove).toHaveBeenCalledExactlyOnceWith(true);
 rerender(drawer({busy:true,unresolved:true},2));
 expect(section("Remove camera").getByRole("status").textContent).toBe("Removing the camera…");
 rerender(drawer({error:"camera_busy"},2));
 expect(section("Remove camera").getByRole("alert").textContent).toMatch(/^Someone is watching this camera/);
 rerender(drawer({change:{camera_id:"room1",catalog_revision:{runtime_epoch:"epoch",generation:2},removed:true}}));
 expect(screen.getByRole("status").textContent).toBe("The camera has been removed.");
 expect(screen.queryByRole("button")).toBeNull();expect(screen.queryByRole("textbox",{name:"Name"})).toBeNull();
});
it("offers to stop everyone's playback with the count, then checks and saves", async () => {
 const user=userEvent.setup();const a={...actions(),checkAndSave:vi.fn()};
 const drawer=(v:Partial<ManagementView>,viewers:number)=>page({settings:roomSettings,...v},a,{camera:room1,viewers});
 const {rerender}=render(drawer({},0));
 // No one watches, so there is no one to stop.
 expect(screen.queryByRole("button",{name:"Stop everyone’s playback…"})).toBeNull();
 rerender(drawer({},3));
 expect(checkAndSave().disabled).toBe(true);
 await user.click(screen.getByRole("button",{name:"Stop everyone’s playback…"}));
 const ask=screen.getByRole("group",{name:/^Stop playback for 3 people/});
 expect(ask.textContent).toContain("Stop playback for 3 people? Their video stops in every browser and can start again once this change is saved or canceled.");
 // The form still needs a change before anyone is stopped.
 await user.click(within(ask).getByRole("button",{name:"Stop playback and save"}));
 expect(a.checkAndSave).not.toHaveBeenCalled();
 await user.type(screen.getByLabelText("New password"),"PRIVATE-PASSWORD");
 await user.click(screen.getByRole("button",{name:"Stop playback and save"}));
 expect(a.checkAndSave).toHaveBeenCalledExactlyOnceWith(expect.any(HTMLVideoElement),{username:"",password:"PRIVATE-PASSWORD"},"",true);
 expect(screen.queryByRole("group",{name:/\?/})).toBeNull();
 // While the change holds the fence, the count no longer blocks a check.
 rerender(drawer({phase:"review",draft:{...update,fenced:true}},3));
 expect(watchers()).toBe("Playback is stopped in every browser until this change is saved or canceled.");
 expect(checkAndSave().disabled).toBe(false);expect(screen.queryByRole("button",{name:/^Stop/})).toBeNull();
});
it("shows a restored draft's new address, so checking again keeps that draft", async () => {
 const user=userEvent.setup();const a={...actions(),checkAndSave:vi.fn()};const moved="rtsp://192.0.2.40:554/live";
 render(page({settings:roomSettings,phase:"review",draft:{...update,endpoint:moved}},a,{camera:room1,viewers:0}));
 expect((screen.getByLabelText("Address") as HTMLInputElement).value).toBe(moved);
 expect(described(screen.getByLabelText("New password"))).toEqual(["Leave blank to check the password you entered again."]);
 await user.click(checkAndSave());
 expect(a.checkAndSave).toHaveBeenCalledExactlyOnceWith(expect.any(HTMLVideoElement),undefined,moved,false);
});
