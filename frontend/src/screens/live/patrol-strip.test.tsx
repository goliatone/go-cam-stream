import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { afterEach, expect, it, vi } from "vitest";
import { CSRF_HEADER, type PatrolStatus } from "../../services/contracts";
import { ManagementClient } from "../../services/management-api";
import PatrolStrip from "./patrol-strip";

afterEach(() => { cleanup(); vi.useRealTimers(); });

const revision = { runtime_epoch: "fixture", generation: 2 };

function fixture(loseStopReply = false) {
  const status: PatrolStatus = {
    active: true, step: 1, step_ends_at: new Date(Date.now() + 18_000).toISOString(),
    catalog_revision: revision, can_manage: true, revision: 3,
    schedule: { enabled: true, start_at: "22:00", time_zone: "UTC", steps: [
      { viewpoint_id: "porch", dwell_seconds: 30 }, { viewpoint_id: "gate", dwell_seconds: 20 },
    ] },
  };
  let stoppedWith = "";
  const fetcher = vi.fn(async (path: string, input?: RequestInit) => {
    if (path === "/api/csrf") return Response.json({ header_name: CSRF_HEADER, token: "fixture" });
    if (path.endsWith("/viewpoints")) return Response.json({
      viewpoints: [{ id: "porch", name: "Porch", managed: true }],
      catalog_revision: revision, revision: 2, capacity: 8, can_manage: false,
    });
    if (path.endsWith("/stop") && input?.method === "POST") {
      stoppedWith = JSON.parse(String(input.body)).operation_key;
      status.active = false;
      delete status.step;
      delete status.step_ends_at;
      status.reason = "stopped";
      if (loseStopReply) return Response.json({ error: { code: "server_unavailable" } }, { status: 503 });
    }
    if (path.startsWith("/api/camera-operations/")) {
      expect(path).toContain(`/api/camera-operations/${stoppedWith}?`);
      return Response.json({ operation_key: stoppedWith, runtime_epoch: revision.runtime_epoch, kind: "patrol_stop", state: "succeeded" });
    }
    return Response.json(status);
  });
  const component = (canManage = true) => <PatrolStrip camera="tapo" client={new ManagementClient(fetcher as typeof fetch)} revision={revision} canManage={canManage} />;
  return { component, status, fetcher };
}

it("counts down the same server deadline after reload and lets a manager stop once", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const f = fixture();
  const first = render(f.component());
  expect(await screen.findByText("Porch")).toBeTruthy();
  expect(screen.getByRole("timer").textContent).toBe("18 s left");
  first.unmount();
  vi.setSystemTime(Date.now() + 7_000);

  render(f.component());
  expect((await screen.findByRole("timer")).textContent).toBe("11 s left");
  expect(screen.getByText("Step 1 of 2")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Stop patrol" }));
  await screen.findByText(/^Patrol stopped/);
  expect(screen.queryByRole("timer")).toBeNull();
  expect(f.fetcher.mock.calls.filter(([path]) => path.endsWith("/stop"))).toHaveLength(1);
});

it("confirms a lost Stop reply without sending a second Stop", async () => {
  const f = fixture(true);
  render(f.component());
  fireEvent.click(await screen.findByRole("button", { name: "Stop patrol" }));
  fireEvent.click(await screen.findByRole("button", { name: "Check again" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Check again" })).toBeNull());
  expect(f.fetcher.mock.calls.filter(([path]) => path.endsWith("/stop"))).toHaveLength(1);
  expect(f.fetcher.mock.calls.filter(([path]) => path.startsWith("/api/camera-operations/"))).toHaveLength(1);
});

it("shows movement operators the paused reason and gives managers the route link", async () => {
  const f = fixture();
  f.status.active = false;
  delete f.status.step;
  delete f.status.step_ends_at;
  f.status.reason = "viewpoint_missing";
  render(f.component(false));
  await screen.findByText("Patrol paused");
  expect(screen.queryByRole("link", { name: "Review patrol" })).toBeNull();
  expect(screen.getByText(/Choose another viewpoint/)).toBeTruthy();
  cleanup();
  render(f.component());
  await waitFor(() => expect(screen.getByRole("link", { name: "Review patrol" }).getAttribute("href")).toBe("/cameras/tapo/patrol"));
});
