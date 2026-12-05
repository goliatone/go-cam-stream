import { expect, it, vi } from "vitest";
import { ManagementFailure } from "./management-api";
import { cameraMutation, runOperation, unknownOperation } from "./operations";

it("settles a change with its own keyed epoch", async () => {
  const work = vi.fn(async () => "saved");
  expect(await runOperation("porch", "epoch-a", work)).toBe("saved");
  expect(work).toHaveBeenCalledWith({ runtime_epoch: "epoch-a", operation_key: expect.stringMatching(/^[0-9a-f]{32}$/) });
});

it("holds only the affected camera until the original operation is confirmed", async () => {
  const original = cameraMutation("epoch-a");
  const next = vi.fn(async () => "next");
  await expect(runOperation("porch", original, async () => {
    throw new ManagementFailure("save_outcome_unknown");
  }, unknownOperation)).rejects.toThrow("save_outcome_unknown");
  await expect(runOperation("porch", "epoch-a", next)).rejects.toThrow("operation_in_progress");
  expect(next).not.toHaveBeenCalled();
  expect(await runOperation("garage", "epoch-a", next)).toBe("next");
  expect(await runOperation("porch", original, async () => "confirmed", unknownOperation)).toBe("confirmed");
  expect(await runOperation("porch", "epoch-a", next)).toBe("next");
});
