import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { afterEach, expect, it, vi } from "vitest";
import type { CameraSummary, DeviceRecording, StreamSummary } from "../services/contracts";
import ClipTools from "./clip-tools";

const path = "/api/cameras/garden";
const archive = `${path}/device-recordings`;
const stream: StreamSummary = { id: "main", name: "Main", capabilities: { video: true, audio: false } };
const recordingID = "a".repeat(32);
const continuation = "b".repeat(32);

function tools(device = true, clips = false) {
  const profile = { ...stream, can_replay_clips: clips };
  const camera: CameraSummary = {
    id: "garden", name: "Garden", availability: "playing", streams: [profile], can_replay_device_recordings: device,
  };
  return <><video aria-label="Live video" /><ClipTools camera={camera} stream={profile} live epoch="epoch" /></>;
}

function item(url: URL, i = 0): DeviceRecording {
  const time = new Date(url.searchParams.get("from")!).getTime() + (60 - i) * 1000;
  return {
    id: i ? i.toString(16).padStart(32, "0") : recordingID,
    camera_id: "garden", origin: "camera", started_at: new Date(time).toISOString(), ended_at: new Date(time + 55000).toISOString(),
  };
}

function fixture(respond = (url: URL) => Response.json({ recordings: [item(url)] })) {
  const fetcher = vi.fn(async (request: string, init?: RequestInit) => {
    const url = new URL(request, "http://localhost");
    if (url.pathname === `${path}/clips`) return Response.json({ clips: [] });
    expect(url.pathname).toBe(archive);
    expect(init?.method).toBe("GET");
    return respond(url);
  });
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}

afterEach(() => { cleanup(); sessionStorage.clear(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("loads the archive only after selection and uses native same-origin ranges without a second download", async () => {
  const fetcher = fixture();
  const page = render(tools(true, true));
  const live = screen.getByLabelText("Live video");
  fireEvent.click(screen.getByRole("button", { name: "Recordings" }));
  await screen.findByText("No Camstream clips for this camera.");
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([`${path}/clips`]);
  fireEvent.click(screen.getByRole("button", { name: "On camera" }));
  fireEvent.click(await screen.findByRole("button", { name: /Play camera recording from/ }, { timeout: 5000 }));
  const video = await screen.findByLabelText(/Camera recording from/);
  expect(video.getAttribute("src")).toBe(`${archive}/${recordingID}/media`);
  expect(fetcher.mock.calls).toHaveLength(2);
  expect(screen.getByLabelText("Live video")).toBe(live);
  page.rerender(tools(false, true));
  expect(screen.queryByLabelText(/Camera recording from/)).toBeNull();
  expect(screen.queryByRole("button", { name: "On camera" })).toBeNull();
  await screen.findByText("No Camstream clips for this camera.");
});

it("filters and paginates an archive-only camera without replacing prior results", async () => {
  const fetcher = fixture(url => {
    const from = new Date(url.searchParams.get("from")!);
    if (from.getFullYear() !== 2020) return Response.json({ recordings: [] });
    if (url.searchParams.get("cursor") === continuation) return Response.json({ recordings: [item(url, 50)] });
    return Response.json({ recordings: Array.from({ length: 50 }, (_, i) => item(url, i)), next_cursor: continuation, next_offset: 50 });
  });
  render(tools());
  fireEvent.click(screen.getByRole("button", { name: "Recordings" }));
  await screen.findByText("No recordings on the camera for this time range.");
  expect(screen.queryByRole("button", { name: "Camstream clips" })).toBeNull();
  fireEvent.input(screen.getByLabelText("From"), { target: { value: "2020-02-03T10:00" } });
  fireEvent.input(screen.getByLabelText("To"), { target: { value: "2020-02-05T11:00" } });
  fireEvent.submit(screen.getByRole("button", { name: "Apply time range" }).closest("form")!);
  expect((await screen.findByRole("alert")).textContent).toContain("up to 24 hours");
  expect(fetcher.mock.calls).toHaveLength(1);
  fireEvent.input(screen.getByLabelText("To"), { target: { value: "2020-02-03T11:00" } });
  fireEvent.submit(screen.getByRole("button", { name: "Apply time range" }).closest("form")!);
  fireEvent.click(await screen.findByRole("button", { name: "Load more recordings" }));
  await waitFor(() => expect(screen.getAllByRole("button", { name: /Play camera recording from/ })).toHaveLength(51));
  const last = new URL(fetcher.mock.lastCall![0], "http://localhost");
  expect(last.searchParams.get("from")).toBe(new Date("2020-02-03T10:00").toISOString());
  expect(last.searchParams.get("cursor")).toBe(continuation);
  expect(last.searchParams.has("offset")).toBe(false);
});

function openWithPacificTransitions() {
  const spring = Date.parse("2026-03-08T10:00:00Z");
  const fall = Date.parse("2026-11-01T09:00:00Z");
  vi.spyOn(Date.prototype, "getTimezoneOffset").mockImplementation(function (this: Date) {
    return this.getTime() >= spring && this.getTime() < fall ? 420 : 480;
  });
  vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-01T09:29:25Z"));
  const fetcher = fixture(() => Response.json({ recordings: [] }));
  render(tools());
  fireEvent.click(screen.getByRole("button", { name: "Recordings" }));
  return fetcher;
}

function applyTimeRange() {
  fireEvent.submit(screen.getByRole("button", { name: "Apply time range" }).closest("form")!);
}

it("preserves the second occurrence in the initial window and can select both occurrences explicitly", async () => {
  const fetcher = openWithPacificTransitions();
  await screen.findByText("No recordings on the camera for this time range.");
  expect((screen.getByLabelText("To") as HTMLInputElement).value).toBe("2026-11-01T01:30");
  expect((screen.getByLabelText("To occurrence") as HTMLSelectElement).value).toBe(String(Date.parse("2026-11-01T09:30:00Z")));
  applyTimeRange();
  await waitFor(() => expect(fetcher.mock.calls).toHaveLength(2));
  const [initial, applied] = fetcher.mock.calls;
  expect(applied?.[0]).toBe(initial?.[0]);

  for (const field of ["From", "To"]) {
    fireEvent.input(screen.getByLabelText(field), { target: { value: "2026-11-01T01:15" } });
  }
  applyTimeRange();
  expect((await screen.findByRole("alert")).textContent).toContain("Choose which occurrence");
  expect(fetcher.mock.calls).toHaveLength(2);
  fireEvent.change(screen.getByLabelText("From occurrence"), { target: { value: String(Date.parse("2026-11-01T08:15:00Z")) } });
  fireEvent.change(screen.getByLabelText("To occurrence"), { target: { value: String(Date.parse("2026-11-01T09:15:00Z")) } });
  applyTimeRange();
  await waitFor(() => expect(fetcher.mock.calls).toHaveLength(3));
  const query = new URL(fetcher.mock.lastCall![0], "http://localhost").searchParams;
  expect(query.get("from")).toBe("2026-11-01T08:15:00.000Z");
  expect(query.get("to")).toBe("2026-11-01T09:15:00.000Z");
});

it("rejects a local time in the spring-forward gap before making a new request", async () => {
  const fetcher = openWithPacificTransitions();
  await screen.findByText("No recordings on the camera for this time range.");
  fireEvent.input(screen.getByLabelText("From"), { target: { value: "2026-03-08T02:30" } });
  fireEvent.input(screen.getByLabelText("To"), { target: { value: "2026-03-08T04:00" } });
  applyTimeRange();
  expect((await screen.findByRole("alert")).textContent).toContain("Enter times that exist");
  expect(fetcher.mock.calls).toHaveLength(1);
});

it.each([
  ["storage_unavailable", 503, "recording storage is unavailable"],
  ["access_denied", 403, "no longer have access"],
])("reports %s from the archive and allows a fresh request", async (code, status, message) => {
  let failed = true;
  fixture(url => failed ? Response.json({ error: { code, message: "private device details" } }, { status })
    : Response.json({ recordings: [item(url)] }));
  render(tools());
  fireEvent.click(screen.getByRole("button", { name: "Recordings" }));
  expect((await screen.findByRole("alert")).textContent).toContain(message);
  expect(screen.queryByText("private device details")).toBeNull();
  failed = false;
  fireEvent.click(screen.getByRole("button", { name: "Refresh recordings" }));
  await screen.findByRole("button", { name: /Play camera recording from/ });
});
