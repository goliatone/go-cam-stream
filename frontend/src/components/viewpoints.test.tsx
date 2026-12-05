import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { afterEach, expect, it, vi } from "vitest";
import { CSRF_HEADER, type Mutation, type Viewpoint } from "../services/contracts";
import { ManagementClient } from "../services/management-api";
import ViewpointPicker from "./viewpoint-picker";
import ViewpointSettings from "./viewpoint-settings";

const epoch = { runtime_epoch: "epoch", generation: 2 };
const vendor: Viewpoint = { id: "vendor", name: "Garden", managed: false };
const owned: Viewpoint = { id: "owned", name: "Porch", managed: true };
const recoveryKey = "camstream.viewpoint-operation.v1.scope.cam";
const json = (body: unknown, status = 200) => Response.json(body, { status });
const refusal = (code: string, status = 409) => json({ error: { code } }, status);

afterEach(() => { cleanup(); sessionStorage.clear(); });

function fixture() {
  const inventory = { viewpoints: [vendor, owned], catalog_revision: epoch, revision: 3, capacity: 8,
    can_manage: true, pending: undefined as Mutation | undefined };
  const fetcher = vi.fn(async (path: string, init?: RequestInit) => {
    if (path === "/api/csrf") return json({ header_name: CSRF_HEADER, token: "csrf" });
    if (init?.method === "GET") return json(inventory);
    if (path.endsWith("/recall")) return json(vendor);
    if (init?.method === "DELETE") {
      inventory.viewpoints = [vendor];
      inventory.revision++;
      return json({ viewpoint: owned, removed: true, revision: inventory.revision });
    }
    const item = { id: "saved", name: "Side gate", managed: true };
    inventory.viewpoints.push(item);
    inventory.revision++;
    return json({ viewpoint: item, revision: inventory.revision });
  });
  const client = new ManagementClient(fetcher as typeof fetch);
  const mutations = () => fetcher.mock.calls.filter(([path, init]) => path !== "/api/csrf" && init?.method !== "GET");
  const settings = () => <ViewpointSettings client={client} camera="cam" revision={epoch} scope="scope" disabled={false} />;
  const picker = () => {
    const say = vi.fn();
    return { say, component: <ViewpointPicker client={client} camera="cam" revision={epoch} busy={false}
      say={say} run={async (_label, action) => action()} /> };
  };
  return { inventory, fetcher, mutations, settings, picker };
}

it("recalls a device-owned chip and fills it after Stop succeeds", async () => {
  const f = fixture();
  f.inventory.can_manage = false;
  const { say, component } = f.picker();
  render(component);
  const recall = await screen.findByRole("button", { name: "Garden, on camera" });
  expect(recall.getAttribute("aria-pressed")).toBe("false");
  expect(recall.classList.contains("on-camera")).toBe(true);
  expect(f.mutations()).toHaveLength(0);
  fireEvent.click(recall);
  await waitFor(() => expect(say).toHaveBeenCalledWith("Recalled Garden."));
  const [[path, init]] = f.mutations() as [[string, RequestInit]];
  expect(path).toBe("/api/cameras/cam/viewpoints/vendor/recall");
  expect(JSON.parse(String(init.body))).toEqual({ operation_key: expect.stringMatching(/^[a-f0-9]{32}$/), runtime_epoch: "epoch", catalog_revision: epoch });
  expect(recall.getAttribute("aria-pressed")).toBe("true");
});

it.each(["unsupported_capability", "access_denied"])("hides discovery refused as %s", async (code) => {
  const callback = vi.fn(async () => refusal(code, code === "access_denied" ? 403 : 409));
  const client = new ManagementClient(callback);
  render(<><ViewpointPicker client={client} camera="cam" revision={epoch} busy={false} say={() => {}}
    run={async (_label, action) => action()} /><ViewpointSettings client={client} camera="cam" revision={epoch} scope="scope" disabled={false} /></>);
  await waitFor(() => expect(callback).toHaveBeenCalledOnce());
  await waitFor(() => expect(screen.queryByRole("region", { name: "Viewpoints" })).toBeNull());
  expect(screen.queryByRole("button", { name: "Viewpoints" })).toBeNull();
});

it("keeps recall available but hides Settings writes when the inventory grants only recall", async () => {
  const f = fixture();
  f.inventory.can_manage = false;
  render(<>{f.picker().component}{f.settings()}</>);
  await screen.findByRole("button", { name: "Garden, on camera" });
  expect(screen.queryByRole("region", { name: "Viewpoints" })).toBeNull();
  expect(f.mutations()).toHaveLength(0);
});

it("reports an unconfirmed Stop without replaying recall", async () => {
  const f = fixture();
  const fallback = f.fetcher.getMockImplementation()!;
  f.fetcher.mockImplementation((path, init) => path.endsWith("/recall")
    ? Promise.resolve(refusal("cleanup_incomplete", 503)) : fallback(path, init));
  const { component, say } = f.picker();
  render(component);
  const recall = await screen.findByRole("button", { name: "Garden, on camera" });
  fireEvent.click(recall);
  expect((await screen.findByRole("alert")).textContent).toContain("couldn’t confirm that the camera stopped");
  expect(say).not.toHaveBeenCalled();
  expect(f.mutations()).toHaveLength(1);
});

it("checks a lost recall reply by its original operation before filling a chip", async () => {
  const f = fixture();
  const fallback = f.fetcher.getMockImplementation()!;
  let operation = "";
  f.fetcher.mockImplementation(async (path, init) => {
    if (path.endsWith("/recall")) {
      operation = JSON.parse(String(init?.body)).operation_key;
      return refusal("server_unavailable", 503);
    }
    if (path.startsWith("/api/camera-operations/")) {
      expect(path).toContain(`/api/camera-operations/${operation}?`);
      return json({ operation_key: operation, runtime_epoch: "epoch", kind: "viewpoint_recall", state: "succeeded" });
    }
    return fallback(path, init);
  });
  const { component, say } = f.picker();
  render(component);
  const chip = await screen.findByRole("button", { name: "Garden, on camera" });
  fireEvent.click(chip);
  const check = await screen.findByRole("button", { name: "Check again" });
  expect(chip).toHaveProperty("disabled", true);
  fireEvent.click(check);
  await waitFor(() => expect(chip.getAttribute("aria-pressed")).toBe("true"));
  expect(say).toHaveBeenCalledWith("Recalled Garden.");
  expect(f.fetcher.mock.calls.filter(([path]) => path.endsWith("/recall"))).toHaveLength(1);
});

it("saves a label and confirms removal only for Camstream-owned positions", async () => {
  const f = fixture();
  render(f.settings());
  const name = await screen.findByLabelText("Viewpoint name");
  expect(screen.queryByRole("button", { name: "Remove Garden" })).toBeNull();
  fireEvent.input(name, { target: { value: "  Side gate  " } });
  fireEvent.click(screen.getByRole("button", { name: "Save current view" }));
  expect(await screen.findByText("Saved Side gate.")).toBeTruthy();
  const [[path, init]] = f.mutations() as [[string, RequestInit]];
  expect(path).toBe("/api/cameras/cam/viewpoints");
  expect(JSON.parse(String(init.body))).toMatchObject({ name: "Side gate", expected_revision: 3, catalog_revision: epoch });
  const remove = await screen.findByRole("button", { name: "Remove Porch" });
  await waitFor(() => expect(remove).toHaveProperty("disabled", false));
  fireEvent.click(remove);
  expect(screen.getByText("Remove Porch from this camera?")).toBeTruthy();
  expect(f.mutations()).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Remove viewpoint" }));
  expect(await screen.findByText("Removed Porch.")).toBeTruthy();
  await waitFor(() => expect(screen.queryByRole("button", { name: "Remove Porch" })).toBeNull());
  expect(f.mutations()[1]?.[1]).toMatchObject({ method: "DELETE" });
  expect(screen.getByText("Garden")).toBeTruthy();
});

it.each(["viewpoint_not_applied", "viewpoint_outcome_unverified"])("resolves %s with the original key after remount", async code => {
  const f = fixture();
  const original: Mutation = { operation_key: "a".repeat(32), runtime_epoch: "prior" };
  sessionStorage.setItem(recoveryKey, JSON.stringify(original));
  f.inventory.catalog_revision = epoch;
  const fallback = f.fetcher.getMockImplementation()!;
  f.fetcher.mockImplementation(async (path, init) => {
    if (!path.endsWith("/resolve")) return fallback(path, init);
    f.inventory.pending = undefined;
    return refusal(code);
  });
  render(f.settings());
  const check = await screen.findByRole("button", { name: "Check again" });
  await waitFor(() => expect(check).toHaveProperty("disabled", false));
  expect(screen.getByRole("button", { name: "Save current view" })).toHaveProperty("disabled", true);
  fireEvent.click(check);
  expect((await screen.findByRole("alert")).textContent).toContain(code === "viewpoint_not_applied"
    ? "You can start a new save or removal" : "Review the positions on the camera");
  expect(f.mutations()[0]?.[0]).toBe("/api/cameras/cam/viewpoint-operations/resolve");
  expect(JSON.parse(String(f.mutations()[0]?.[1]?.body))).toEqual(original);
  expect(sessionStorage.getItem(recoveryKey)).toBeNull();
  await waitFor(() => expect(screen.getByRole("button", { name: "Remove Porch" })).toHaveProperty("disabled", false));
});

it("persists only recovery metadata after a lost save reply and never sends the write again", async () => {
  const f = fixture();
  const fallback = f.fetcher.getMockImplementation()!;
  f.fetcher.mockImplementation(async (path, init) => {
    if (path.endsWith("/resolve")) return refusal("save_outcome_unknown", 503);
    if (path.endsWith("/viewpoints") && init?.method === "POST") return refusal("save_outcome_unknown", 503);
    return fallback(path, init);
  });
  render(f.settings());
  fireEvent.input(await screen.findByLabelText("Viewpoint name"), { target: { value: "Private label" } });
  fireEvent.click(screen.getByRole("button", { name: "Save current view" }));
  const check = await screen.findByRole("button", { name: "Check again" });
  await waitFor(() => expect(check).toHaveProperty("disabled", false));
  const record = JSON.parse(sessionStorage.getItem(recoveryKey)!);
  expect(record).toEqual({ operation_key: expect.stringMatching(/^[a-f0-9]{32}$/), runtime_epoch: "epoch" });
  fireEvent.click(check);
  await waitFor(() => expect(f.mutations()).toHaveLength(2));
  expect(JSON.parse(String(f.mutations()[1]?.[1]?.body))).toEqual(record);
  expect(screen.getByRole("button", { name: "Save current view" })).toHaveProperty("disabled", true);
});
