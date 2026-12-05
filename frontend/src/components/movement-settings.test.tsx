import { cleanup, render, screen } from "@testing-library/preact";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { CSRF_HEADER, CSRF_PATH, type MovementDraft, type SaveMovementDraftRequest } from "../services/contracts";
import { ManagementClient } from "../services/management-api";
import MovementSettingsPanel from "./movement-settings";

afterEach(cleanup);

it.each(["not_committed", "succeeded"] as const)("checks the original movement save when its outcome is %s", async state => {
  const user = userEvent.setup();
  const revision = {runtime_epoch: "epoch", generation: 1};
  const change = {camera_id: "camera", catalog_revision: {...revision, generation: 2}};
  const draft: MovementDraft = {
    id: "draft", camera_id: "camera", revision: 1, expires_at: "2030-01-01T00:00:00Z",
    state: "needs_check", checked: false, tested: false, read_only: false,
  };
  const writes: SaveMovementDraftRequest[] = [];
  const lookups: string[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    const path = String(input);
    if (path === CSRF_PATH) return Response.json({header_name: CSRF_HEADER, token: "fixture"});
    if (path === "/api/cameras/camera/settings/movement") {
      return Response.json({
        state: "unconfigured", invert_pan: false, enabled: false, read_only: false,
        can_reuse_sign_in: true, catalog_revision: revision,
      });
    }
    if (path.endsWith("/drafts")) return Response.json(draft);
    if (path.endsWith("/check")) return Response.json({...draft, revision: 2, checked: true});
    if (path.endsWith("/test-move")) return Response.json({...draft, revision: 3, checked: true, tested: true});
    if (path.endsWith("/save")) {
      writes.push(JSON.parse(String(init?.body)) as SaveMovementDraftRequest);
      if (writes.length === 1) {
        return Response.json({error: {code: state === "not_committed" ? "operation_in_progress" : "save_outcome_unknown"}}, {status: 409});
      }
      return Response.json(change);
    }
    if (path.startsWith("/api/camera-operations/")) {
      lookups.push(path);
      return Response.json({
        operation_key: writes[0]!.operation_key, kind: "movement_save", runtime_epoch: "epoch", state,
        ...(state === "succeeded" ? {change} : {error: {code: "operation_in_progress"}}),
      });
    }
    throw Error("Unexpected fixture route");
  };
  const refresh = vi.fn(async () => {});
  render(<MovementSettingsPanel camera="camera" client={new ManagementClient(fetcher)} disabled={false} live={false} inline onSaved={refresh} onClose={() => {}} />);
  await user.click(await screen.findByRole("button", {name: "Set up pan and tilt"}));
  expect(screen.getByText("Connect controls").getAttribute("aria-current")).toBe("step");
  await user.click(await screen.findByRole("button", {name: "Check pan and tilt"}));
  const move = await screen.findByRole("button", {name: "Test move"});
  expect(screen.getByText("Try a small move").getAttribute("aria-current")).toBe("step");
  await user.click(move);
  await user.click(await screen.findByRole("checkbox", {name: "The camera moved as expected and stopped"}));
  expect(screen.getByText("Enable controls").getAttribute("aria-current")).toBe("step");
  const submit = {name: "Save movement settings"};
  await user.click(screen.getByRole("button", submit));
  await user.click(await screen.findByRole("button", {name: "Check save"}));
  const lookup = "/api/camera-operations/" + writes[0]!.operation_key;
  expect(lookups).toEqual([lookup + "?runtime_epoch=epoch&candidate_id=camera&draft_id=draft&kind=movement_save"]);
  expect(writes).toHaveLength(1);
  if (state === "not_committed") {
    await user.click(await screen.findByRole("button", submit));
    expect(writes).toHaveLength(2);
    expect(writes[1]!.operation_key).not.toBe(writes[0]!.operation_key);
    expect(writes[1]!.expected_revision).toBe(writes[0]!.expected_revision);
  }
  await screen.findByText("Movement settings saved.");
  expect(refresh).toHaveBeenCalledWith(change.catalog_revision);
});
