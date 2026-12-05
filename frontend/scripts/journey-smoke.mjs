// Keyboard journeys on an isolated Go host and a controlled RTSP fixture.
// The fixture executable stops or restores only the isolated test origin.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { promisify } from "node:util";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const {
  SMOKE_ORIGIN: origin, SMOKE_ENDPOINT: endpoint,
  SMOKE_REPLACEMENT_ENDPOINT: replacement, SMOKE_SOURCE_FAULT: fault,
  SMOKE_USERNAME: username, SMOKE_PASSWORD: password,
  SMOKE_CHROME: executablePath, SMOKE_VIEWER_ONLY: viewerOnly,
} = process.env;
const width = Number(process.env.SMOKE_WIDTH || 1440);
assert(origin && [1440, 375].includes(width), "Set SMOKE_ORIGIN and SMOKE_WIDTH (1440 or 375).");
if (!viewerOnly) assert(endpoint && replacement && fault, "The manager journey needs an unsaved source, a replacement and a fixture fault executable.");

const browser = await chromium.launch({ headless: true, ...(executablePath && { executablePath }) });
const context = await browser.newContext({
  viewport: { width, height: width === 375 ? 812 : 900 },
  hasTouch: width === 375,
  ignoreHTTPSErrors: true,
});
const page = await context.newPage();
const faults = [];
page.on("pageerror", error => faults.push(error.name));
const to = path => new URL(path, origin).href;
const cameraName = "Release journey camera";
const main = () => page.getByRole("main");
const heading = name => page.getByRole("heading", { level: 1, name, exact: true });
const nav = name => page.getByRole("navigation", { name: "Main" }).getByRole("link", { name, exact: true });
const button = name => main().getByRole("button", { name, exact: true });
const link = name => main().getByRole("link", { name, exact: true });
const field = name => main().getByLabel(name, { exact: true });
let step = "opening the Go host";

async function read(path) {
  const response = await page.request.get(to(path));
  assert.equal(response.status(), 200, `GET ${path}`);
  return response.json();
}

async function reach(control) {
  await control.waitFor({ timeout: 30000 });
  for (let index = 0; index < 100; index++) {
    if (await control.evaluate(element => element === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  throw Error("A named control was unreachable by keyboard.");
}

async function activate(control) {
  await reach(control);
  await page.keyboard.press("Enter");
}

async function type(control, value) {
  await reach(control);
  await page.keyboard.press(process.platform === "darwin" ? "Meta+A" : "Control+A");
  await page.keyboard.insertText(value);
}

async function expectScreen(pathname, name, title, { focus = false, reload = false } = {}) {
  await page.waitForURL(url => url.pathname === pathname);
  const h1 = heading(name);
  await h1.waitFor();
  await page.waitForFunction(title => document.title === title, title);
  if (focus) await page.waitForFunction(() => document.querySelector(".screen h1") === document.activeElement);
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "Page overflows the viewport.");
  if (reload) {
    const before = page.url();
    await page.reload();
    await h1.waitFor();
    await page.waitForFunction(title => document.title === title, title);
    assert.equal(page.url(), before);
  }
}

async function decoded(target = page) {
  await target.waitForFunction(() => {
    const video = document.querySelector(".video-stage video");
    return video && !video.paused && video.videoWidth > 0 && video.getVideoPlaybackQuality().totalVideoFrames >= 2;
  }, undefined, { timeout: 30000 });
}

async function attentionFor(camera) {
  const result = await page.evaluate(async id => {
    const response = await fetch("/api/camera-summaries");
    if (!response.ok) return;
    const { cameras } = await response.json();
    return cameras.find(item => item.camera_id === id)?.attention;
  }, camera);
  return result ?? [];
}

async function manager() {
  assert((await read("/api/capabilities")).can_manage_cameras);
  assert.equal((await read("/api/cameras")).cameras.length, 0, "The manager journey needs an empty fixture.");
  step = "first-run source and details";
  await page.goto(origin);
  await expectScreen("/add", "Add camera", "Add camera · Source · camstream");
  await activate(button("Continue"));
  await expectScreen("/add/details", "Add camera", "Add camera · Details · camstream", { focus: true });
  await type(field("Camera name"), cameraName);
  await type(field("RTSP address"), endpoint);
  if (username) {
    await reach(main().getByRole("switch", { name: "Requires sign-in" }));
    await page.keyboard.press("Space");
    await type(field("Username"), username);
    await type(field("Password"), password ?? "");
  }

  step = "connection check";
  await activate(button("Check connection"));
  await expectScreen("/add/check", "Add camera", "Add camera · Check · camstream", { focus: true });
  step = "saving the verified camera";
  await activate(button("Save camera"));
  await expectScreen("/add/done", "Camera saved", "Camera saved · camstream", { focus: true, reload: true });
  const id = new URL(page.url()).searchParams.get("camera");
  assert(id, "The saved page lacks its camera ID.");
  step = "playing the saved camera";
  await activate(link("Watch now"));
  await page.waitForURL(url => url.pathname === "/live");
  await heading(cameraName).waitFor();
  await page.waitForFunction(() => document.querySelector(".screen h1") === document.activeElement);
  await decoded();
  await expectScreen("/live", cameraName, cameraName + " · Live · camstream");
  const observer = await context.newPage();
  await observer.goto(to("/live?camera=" + id));
  await decoded(observer);
  await page.bringToFront();

  step = "camera tabs and their addresses";
  await activate(nav("Cameras"));
  await expectScreen("/cameras", "Cameras", "Cameras · camstream", { focus: true });
  const row = page.getByRole("table").getByRole("row", { name: new RegExp(cameraName) });
  const listStatus = await row.locator("td").first().innerText();
  await activate(row.getByRole("rowheader").getByRole("link", { name: new RegExp(cameraName) }));
  const camera = `/cameras/${id}`;
  await expectScreen(camera, cameraName, cameraName + " · Overview · camstream", { focus: true });
  if (listStatus) assert.match(await main().locator(".page-head").innerText(), new RegExp(listStatus.trim()));
  const tabs = () => page.getByRole("navigation", { name: "Camera", exact: true });
  await tabs().waitFor();
  const available = await tabs().getByRole("link").all();
  const destinations = await Promise.all(available.map(tab => tab.evaluate(node => [node.textContent.trim(), new URL(node.href).pathname])));
  for (const [label, path] of destinations) {
    const tab = tabs().getByRole("link", { name: label, exact: true });
    if (await tab.getAttribute("aria-current") !== "page") {
      await activate(tab);
      assert(await tab.evaluate(element => element === document.activeElement), "Focus moved away from the chosen tab.");
    }
    await expectScreen(path, cameraName, cameraName + ` · ${label} · camstream`, { reload: true });
    assert.equal(await tabs().getByRole("link", { name: label, exact: true }).getAttribute("aria-current"), "page");
  }

  step = "repairing a reported camera connection problem";
  await promisify(execFile)(fault, ["stop"], { timeout: 20000 });
  await page.waitForFunction(async id => {
    const summary = await fetch("/api/camera-summaries").then(response => response.json());
    return summary.cameras?.some(row => row.camera_id === id && row.attention.length > 0);
  }, id, { timeout: 60000, polling: 1000 });
  const attention = await attentionFor(id);
  await activate(nav("Cameras"));
  const card = main().getByRole("article").filter({ has: page.getByRole("heading", { name: cameraName, exact: true }) });
  const reconnect = card.getByRole("button", { name: "Reconnect", exact: true });
  const repair = card.getByRole("link", { name: /(?:Fix|Check) connection/ });
  await reconnect.or(repair).first().waitFor();
  if (await reconnect.isVisible()) {
    step = "reconnecting the failed source";
    await activate(reconnect);
    const dialog = page.getByRole("dialog", { name: `Reconnect ${cameraName}?` });
    await promisify(execFile)(fault, ["restore"], { timeout: 20000 });
    await activate(dialog.getByRole("button", { name: "Reconnect camera" }));
    await dialog.waitFor({ state: "hidden" });
    await card.waitFor({ state: "hidden" });
    await activate(row.getByRole("rowheader").getByRole("link", { name: new RegExp(cameraName) }));
    await activate(tabs().getByRole("link", { name: "Connection", exact: true }));
  } else {
    await activate(repair);
  }
  step = "checking and saving a replacement address";
  await expectScreen(camera + "/connection", cameraName, cameraName + " · Connection · camstream");
  await type(field("Address"), replacement);
  const stop = main().getByRole("checkbox", { name: /Stop playback/ });
  if (await stop.isVisible()) {
    await reach(stop);
    await page.keyboard.press("Space");
  }
  await activate(button("Check and save"));
  await main().getByText(/The camera now uses the new/).waitFor({ timeout: 45000 });
  await activate(button("Watch now"));
  await page.waitForURL(url => url.pathname === "/live" && url.searchParams.get("camera") === id);
  await decoded();
  assert(!(await attentionFor(id)).some(code => attention.includes(code)), "Original attention remained after the checked repair.");
  await observer.close();
}

async function viewer() {
  assert.equal((await read("/api/capabilities")).can_manage_cameras, false);
  assert.equal((await page.request.get(to("/api/camera-summaries"))).status(), 403);
  const catalog = (await read("/api/cameras")).cameras;
  assert.ok(catalog.length >= 2, "The viewer needs the saved camera and a second fixture camera.");

  step = "viewer navigation and restricted management routes";
  await page.goto(to("/live?camera=" + catalog[0].id));
  await heading(catalog[0].name).waitFor();
  await page.keyboard.press("2");
  await page.waitForURL(url => url.searchParams.get("camera") === catalog[1].id);
  await heading(catalog[1].name).waitFor();
  await page.keyboard.press("g");
  await expectScreen("/live/wall", "All cameras", "All cameras · camstream", { focus: true, reload: true });
  await activate(nav("Cameras"));
  await expectScreen("/cameras", "Cameras", "Cameras · camstream", { focus: true });
  assert.equal(await button("Add camera").count(), 0);
  const camera = catalog[1];
  const table = main().getByRole("table");
  const choice = table.getByRole("rowheader").getByRole("link", { name: new RegExp(camera.name) });
  await activate(choice);
  await expectScreen("/cameras/" + camera.id, camera.name, camera.name + " · Overview · camstream", { focus: true, reload: true });
  assert.equal(await main().getByRole("navigation", { name: "Camera", exact: true }).count(), 0);
  await page.goto(to("/add"));
  await main().getByText(/Adding cameras needs a camera manager/).waitFor();
  assert.equal(await button("Continue").count(), 0);
  await activate(link("Back to Live"));
  await page.waitForURL(url => url.pathname === "/live");
}

try {
  await (viewerOnly ? viewer() : manager());
  assert.deepEqual(faults, [], "The browser reported JavaScript errors.");
  console.log(`PASS: ${viewerOnly ? "watching" : "first run and looking after"} at ${width} px`);
} catch (error) {
  const buttons = await main().getByRole("button").allTextContents().catch(() => []);
  const waitingFor = String(error).match(/waiting for ([^\n]+)/)?.[1];
  const details = [String(error).split("\n")[0], waitingFor, new URL(page.url()).pathname, ...buttons].filter(Boolean).join(" | ");
  console.error(step + ": " + [endpoint, replacement, username, password].filter(Boolean).reduce((safe, value) => safe.replaceAll(value, "[redacted]"), details));
  process.exitCode = 1;
} finally {
  await browser.close();
}
