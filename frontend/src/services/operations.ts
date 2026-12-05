import type { Mutation } from "./contracts";
import { ManagementFailure, managementCode } from "./management-api";
import { operationKey } from "./management-storage";
import { createStore, useStore } from "../stores/store";

type OperationState = { mutation: Mutation; state: "pending" | "unknown" };
const operations = createStore<ReadonlyMap<string, OperationState>>(new Map());

export function operationInProgress(camera: string) {
  return operations.get().has(camera);
}

export function useOperation(camera: string) {
  return useStore(operations, states => states.get(camera)?.state ?? "idle");
}

function publish(camera: string, state?: OperationState) {
  const next = new Map(operations.get());
  if (state) next.set(camera, state);
  else next.delete(camera);
  operations.set(next);
}

export function cameraMutation(runtime_epoch: string): Mutation {
  return { runtime_epoch, operation_key: operationKey() };
}

export function unknownOperation(reason: unknown) {
  return ["server_unavailable", "save_outcome_unknown", "operation_in_progress", "deadline_exceeded", "internal"]
    .includes(managementCode(reason));
}

/**
 * A camera has one mutation in flight. An unconfirmed operation keeps its key
 * until the caller checks its receipt or safely retries the same request.
 * Reads and current camera viewing do not need the slot.
 */
export async function runOperation<T>(
  camera: string,
  token: string | Mutation,
  work: (mutation: Mutation) => Promise<T>,
  uncertain?: (reason: unknown) => boolean,
): Promise<T> {
  const mutation = typeof token === "string" ? cameraMutation(token) : token;
  const current = operations.get().get(camera);
  if (current && (current.state === "pending" ||
    current.mutation.runtime_epoch === mutation.runtime_epoch && current.mutation.operation_key !== mutation.operation_key))
    throw new ManagementFailure("operation_in_progress");

  publish(camera, { mutation, state: "pending" });
  try {
    const result = await work(mutation);
    settleOperation(camera, mutation);
    return result;
  } catch (reason) {
    if (uncertain?.(reason) && operations.get().get(camera)?.mutation === mutation)
      publish(camera, { mutation, state: "unknown" });
    else settleOperation(camera, mutation);
    throw reason;
  }
}

export function settleOperation(camera: string, mutation: Mutation) {
  const active = operations.get().get(camera)?.mutation;
  if (active?.operation_key === mutation.operation_key && active.runtime_epoch === mutation.runtime_epoch)
    publish(camera);
}
