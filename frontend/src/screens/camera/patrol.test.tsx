import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { afterEach, expect, it, vi } from "vitest";
import { CSRF_HEADER, type PatrolSchedule, type PatrolStatus, type Viewpoint } from "../../services/contracts";
import { ManagementClient } from "../../services/management-api";
import PatrolSettings from "./patrol";

const revision = { runtime_epoch: "epoch", generation: 2 };
const garden: Viewpoint = { id: "garden", name: "Garden", managed: false };
const porch: Viewpoint = { id: "porch", name: "Porch", managed: true };
const route: PatrolSchedule = {
  enabled: true, time_zone: "America/Los_Angeles", start_at: "07:30",
  steps: [{ viewpoint_id: garden.id, dwell_seconds: 12 }, { viewpoint_id: porch.id, dwell_seconds: 15 }],
};
const next = "2026-12-03T15:30:00Z";
const button = (name: string) => screen.getByRole("button", { name });
const enter = (name: string, value: string) => fireEvent.input(screen.getByLabelText(name), { target: { value } });
const choose = (step: number, value: string) => fireEvent.change(screen.getByLabelText(`Viewpoint ${step}`), { target: { value } });

afterEach(() => { cleanup(); vi.useRealTimers(); });

function fixture(schedule?: PatrolSchedule) {
  const server: PatrolStatus = {
    catalog_revision: revision, revision: schedule ? 1 : 0, can_manage: true, active: false,
    ...(schedule ? { schedule } : {}),
  };
  let inventory = [garden, porch];
  let saveReply: (() => Response) | undefined;
  const fetcher = vi.fn(async (path: string, init?: RequestInit) => {
    if (path === "/api/csrf") return Response.json({ header_name: CSRF_HEADER, token: "csrf" });
    if (path.endsWith("/viewpoints")) {
      return Response.json({ catalog_revision: revision, revision: 1, capacity: 8, can_manage: true, viewpoints: inventory });
    }
    if (init?.method === "PUT") {
      const request = JSON.parse(String(init.body));
      server.schedule = request.schedule;
      server.revision++;
      if (server.schedule?.enabled) server.next_run = next;
      else delete server.next_run;
      if (saveReply) return saveReply();
    }
    if (path.endsWith("/run")) {
      server.active = true;
      server.step = 1;
      delete server.reason;
    }
    if (path.endsWith("/stop")) {
      server.active = false;
      delete server.step;
      server.reason = "stopped";
    }
    return Response.json(server);
  });
  const client = new ManagementClient(fetcher as typeof fetch);
  return {
    server, fetcher, setInventory: (items: Viewpoint[]) => { inventory = items; },
    setSaveReply: (reply: () => Response) => { saveReply = reply; },
    render: (canMove = true) => render(<PatrolSettings client={client} camera="cam" revision={revision} canMove={canMove} disabled={false} />),
    writes: () => fetcher.mock.calls.filter(([path, init]) => path !== "/api/csrf" && init?.method !== "GET"),
  };
}

it("edits a verified route, sends it in order, and runs and stops the saved schedule", async () => {
  const f = fixture();
  f.render();
  fireEvent.click(await screen.findByRole("button", { name: "Set up patrol" }));
  await screen.findAllByRole("option", { name: "Garden" });
  choose(1, garden.id);
  choose(2, garden.id);
  expect(button("Save patrol schedule")).toHaveProperty("disabled", true);
  choose(2, porch.id);
  enter("Dwell 1 (seconds)", "301");
  expect(button("Save patrol schedule")).toHaveProperty("disabled", true);
  enter("Dwell 1 (seconds)", "12");
  enter("Dwell 2 (seconds)", "15");
  fireEvent.click(button("Move step 2 up"));
  fireEvent.click(button("Add step"));
  expect(button("Save patrol schedule")).toHaveProperty("disabled", true);
  fireEvent.click(button("Remove step 3"));
  enter("Start time", "07:30");
  enter("Time zone", "America/Los_Angeles");
  fireEvent.click(screen.getByLabelText("Run every day"));
  await waitFor(() => expect(button("Save patrol schedule")).toHaveProperty("disabled", false));
  fireEvent.click(button("Save patrol schedule"));
  await screen.findByText("Patrol schedule saved.");
  expect(screen.getByText(/Next run/).querySelector("time")?.dateTime).toBe(next);
  const [path, init] = f.writes()[0]!;
  expect(path).toBe("/api/cameras/cam/patrol");
  expect(init?.headers).toMatchObject({ [CSRF_HEADER]: "csrf" });
  expect(JSON.parse(String(init?.body))).toMatchObject({
    catalog_revision: revision, runtime_epoch: "epoch", expected_revision: 0,
    schedule: { ...route, steps: [...route.steps].reverse() },
  });

  fireEvent.click(button("Run now"));
  await screen.findByText("Patrol running · Step 1 of 2");
  fireEvent.click(button("Stop patrol"));
  await screen.findByText(/^Patrol stopped\./, { selector: 'div[role="status"] p' });
  expect(screen.getByText("Daily schedule enabled")).toBeTruthy();
  expect(f.writes().map(([url, request]) => [url.split("/").at(-1), request?.method])).toEqual([
    ["patrol", "PUT"], ["run", "POST"], ["stop", "POST"],
  ]);
});

it("keeps a dirty draft through polling and requires reloading when its saved revision changes", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
  const f = fixture(route);
  f.render();
  fireEvent.click(await screen.findByRole("button", { name: "Edit patrol schedule" }));
  enter("Dwell 2 (seconds)", "21");
  const reads = () => f.fetcher.mock.calls.filter(([path]) => path.endsWith("/patrol")).length;
  await act(async () => { await vi.advanceTimersByTimeAsync(4_000); });
  expect(reads()).toBeGreaterThan(1);
  expect(screen.getByLabelText("Dwell 2 (seconds)")).toHaveProperty("value", "21");
  f.server.revision++;
  f.server.schedule = { ...route, steps: [...route.steps].reverse() };
  await act(async () => { await vi.advanceTimersByTimeAsync(4_000); });
  fireEvent.click(await screen.findByRole("button", { name: "Load saved route" }));
  expect(screen.getByLabelText("Viewpoint 1")).toHaveProperty("value", porch.id);
  expect(screen.getByLabelText("Dwell 2 (seconds)")).toHaveProperty("value", "12");
  expect(f.writes()).toHaveLength(0);
});

it("allows disabling a suspended route whose viewpoint is missing and reconciles a lost save response", async () => {
  const f = fixture(route);
  f.setInventory([porch]);
  f.setSaveReply(() => Response.json({ error: { code: "server_unavailable" } }, { status: 503 }));
  f.server.reason = "viewpoint_missing";
  f.render();
  fireEvent.click(await screen.findByRole("button", { name: "Edit patrol schedule" }));
  expect(button("Run now")).toHaveProperty("disabled", true);
  expect(button("Save patrol schedule")).toHaveProperty("disabled", true);
  fireEvent.click(screen.getByLabelText("Run every day"));
  expect(button("Save patrol schedule")).toHaveProperty("disabled", false);
  fireEvent.click(button("Save patrol schedule"));
  await screen.findByText("Patrol schedule saved.");
  expect(f.server.schedule?.enabled).toBe(false);
  expect(f.writes()).toHaveLength(1);
});

it("exposes no controls to a read-only viewer", async () => {
  const f = fixture();
  f.server.can_manage = false;
  f.render(false);
  await waitFor(() => expect(screen.queryByRole("region", { name: "Patrol" })).toBeNull());
  expect(f.writes()).toHaveLength(0);
});

it("lets a movement operator run a saved route without editing it", async () => {
  const f = fixture(route);
  f.server.can_manage = false;
  f.render();
  fireEvent.click(await screen.findByRole("button", { name: "Run now" }));
  await screen.findByText("Patrol running · Step 1 of 2");
  expect(screen.queryByRole("button", { name: "Edit patrol schedule" })).toBeNull();
  expect(button("Stop patrol")).toBeTruthy();
});
