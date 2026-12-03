import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { afterEach, expect, it, vi } from "vitest";
import ClipTools from "./clip-tools";
import type { CameraSummary, Clip, ClipCapture, StreamSummary } from "../services/contracts";
import { CSRF_HEADER } from "../services/contracts";

const cameraPath = "/api/cameras/garden";
const captureID = "a".repeat(32);
const date = "2026-12-03T20:00:00Z";
const start = `${cameraPath}/streams/default/clip-captures`;
const capturePath = `${cameraPath}/clip-captures/${captureID}`;
const sample: Clip = {
  id: captureID, origin: "camstream", camera_id: "garden", stream_id: "default",
  started_at: date, expires_at: "2026-12-10T20:00:00Z", bytes: 512,
};
const result = (state: ClipCapture["state"], error_code?: ClipCapture["error_code"]): ClipCapture => ({
  id: captureID, camera_id: "garden", stream_id: "default", state, started_at: date, deadline: "2026-12-03T20:01:00Z",
  ...(state === "saved" ? { clip_id: captureID } : {}),
  ...(error_code ? { error_code } : {}),
});
const json = (body: unknown, status = 200) => Response.json(body, { status });

function fixture() {
  let capture: ClipCapture | undefined;
  let clips: Clip[] = [];
  let refusal: [string, number] | undefined;
  let head = 200;
  let unsettled = false;
  let lost = false;
  const fetcher = vi.fn(async (path: string, init?: RequestInit) => {
    if (path === "/api/csrf") return json({ token: "csrf-token", header_name: CSRF_HEADER });
    if (path === start) {
      if (refusal) return json({ error: { code: refusal[0] } }, refusal[1]);
      capture ??= result("recording");
      if (lost) { lost = false; throw new Error("reply dropped"); }
      return json(capture);
    }
    if (path === capturePath + "/stop") {
      capture = result(unsettled ? "stopping" : "saved");
      if (!unsettled) clips = [sample];
      return json(capture);
    }
    if (path === capturePath) return json(capture);
    if (path === cameraPath + "/clips") return json({ clips });
    if (path === cameraPath + "/clips/" + sample.id + "/media" && init?.method === "HEAD") {
      return new Response(null, { status: head, headers: { "Content-Type": "video/mp4" } });
    }
    return json({ error: { code: "not_found" } }, 404);
  });
  vi.stubGlobal("fetch", fetcher);
  return {
    fetcher,
    refuse(code: string, status: number) { refusal = [code, status]; },
    loseStart() { lost = true; },
    stopLater() { unsettled = true; },
    settle(outcome: ClipCapture) { capture = outcome; if (outcome.state === "saved") clips = [sample]; },
    items(value: Clip[]) { clips = value; },
    denyMedia() { head = 403; },
  };
}

function tools({ live = true, capture = true, replay = true, epoch = "epoch" } = {}) {
  const stream: StreamSummary = {
    id: "default", name: "Main", capabilities: { video: true, audio: false },
    can_capture_clips: capture, can_replay_clips: replay,
  };
  const camera: CameraSummary = { id: "garden", name: "Garden", availability: "playing", streams: [stream] };
  return <ClipTools camera={camera} stream={stream} live={live} epoch={epoch} />;
}

afterEach(() => { cleanup(); sessionStorage.clear(); vi.unstubAllGlobals(); });

it("starts only with live video, waits for Stop settlement, and plays through the authenticated media route", async () => {
  const f = fixture();
  f.stopLater();
  const { rerender } = render(<><video aria-label="Live video" />{tools({ live: false })}</>);
  const live = screen.getByLabelText("Live video");
  expect(screen.getByRole("button", { name: "Record clip" })).toHaveProperty("disabled", true);
  rerender(<><video aria-label="Live video" />{tools()}</>);
  fireEvent.click(screen.getByRole("button", { name: "Recordings" }));
  await screen.findByText("No Camstream clips for this camera.");
  fireEvent.click(screen.getByRole("button", { name: "Close recordings" }));
  fireEvent.click(screen.getByRole("button", { name: "Record clip" }));
  fireEvent.click(await screen.findByRole("button", { name: "Stop recording" }));
  expect(await screen.findByText("Finishing clip…")).toBeTruthy();
  f.settle(result("saved"));
  expect(await screen.findByText("Clip saved.", {}, { timeout: 2400 })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Recordings" }));
  fireEvent.click(await screen.findByRole("button", { name: /Play clip from/ }));
  const video = await screen.findByLabelText(/Saved clip from/);
  expect(video.getAttribute("src")).toBe(cameraPath + "/clips/" + sample.id + "/media");
  expect(screen.getByLabelText("Live video")).toBe(live);
  const init = f.fetcher.mock.calls.find(([path]) => path === start)?.[1];
  expect(init?.headers).toEqual(expect.objectContaining({ [CSRF_HEADER]: "csrf-token" }));
  expect(JSON.parse(String(init?.body))).toMatchObject({ seconds: 60, runtime_epoch: "epoch" });
  expect(f.fetcher.mock.calls.find(([path]) => path.endsWith("/stop"))?.[1]).not.toHaveProperty("body");
});

it.each([
  ["capacity_exceeded", 429, "Clip capacity is full"],
  ["storage_unavailable", 503, "Camstream clip storage is unavailable"],
  ["access_denied", 403, "Clip capture is no longer available"],
])("reports %s and leaves live video and future explicit attempts available", async (code, status, message) => {
  const f = fixture();
  f.refuse(code, status);
  render(tools());
  fireEvent.click(screen.getByRole("button", { name: "Record clip" }));
  expect((await screen.findByRole("alert")).textContent).toContain(message);
  expect(screen.getByRole("button", { name: "Record clip" })).toHaveProperty("disabled", false);
  expect(f.fetcher.mock.calls.filter(([path]) => path === start)).toHaveLength(1);
});

it("recovers a lost reply with the original start key and checks a remembered capture without starting again", async () => {
  const f = fixture();
  f.loseStart();
  const page = render(tools());
  fireEvent.click(screen.getByRole("button", { name: "Record clip" }));
  expect((await screen.findByRole("alert")).textContent).toContain("couldn’t confirm the start");
  page.unmount();
  const recovered = render(tools());
  expect(f.fetcher.mock.calls.filter(([path]) => path === start)).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Retry recording request" }));
  await screen.findByRole("button", { name: "Stop recording" });
  const posts = f.fetcher.mock.calls.filter(([path]) => path === start);
  expect(posts).toHaveLength(2);
  expect(posts[0]?.[1]?.body).toEqual(posts[1]?.[1]?.body);
  recovered.unmount();
  render(tools({ live: false }));
  await screen.findByRole("button", { name: "Stop recording" }, { timeout: 2400 });
  expect(f.fetcher.mock.calls.filter(([path]) => path === start)).toHaveLength(2);
});

it("keeps capture and replay grants independent and refuses clip media when access is denied", async () => {
  const f = fixture();
  f.items([sample]);
  f.denyMedia();
  const { rerender } = render(tools({ replay: false }));
  expect(screen.queryByRole("button", { name: "Recordings" })).toBeNull();
  rerender(tools({ capture: false }));
  expect(screen.queryByRole("button", { name: "Record clip" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Recordings" }));
  fireEvent.click(await screen.findByRole("button", { name: /Play clip from/ }));
  expect((await screen.findByRole("alert")).textContent).toContain("access has changed");
  expect(screen.queryByLabelText(/Saved clip from/)).toBeNull();
  rerender(tools({ capture: false, replay: false }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});
