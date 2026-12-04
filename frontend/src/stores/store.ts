import { useEffect, useRef, useState } from "preact/hooks";
import type { CatalogStore } from "./catalog";
import type { ManagementStore } from "./management";
import type { PlaybackStore } from "./playback";

/** A value that screens read and subscribe to. */
export interface Store<T> {
  get(): T;
  set(value: T): void;
  /** Calls `listener` after every set; returns the unsubscribe. */
  subscribe(listener: () => void): () => void;
}

export function createStore<T>(value: T): Store<T> {
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(next) {
      value = next;
      listeners.forEach((listener) => listener());
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/**
 * The store's value, or what `select` picks from it. The component renders
 * again when that changes, so a pick should be a value or a kept reference.
 */
export function useStore<T>(store: Store<T>): T;
export function useStore<T, S>(store: Store<T>, select: (value: T) => S): S;
export function useStore<T, S>(
  store: Store<T>,
  select: (value: T) => S = (value) => value as unknown as S,
) {
  const picked = select(store.get());
  // A new object always renders.
  const [, render] = useState({});
  const latest = useRef([select, picked] as const);
  latest.current = [select, picked];
  useEffect(() => {
    const check = () => {
      const [pick, last] = latest.current;
      if (!Object.is(pick(store.get()), last)) render({});
    };
    // A change between this render and the subscription renders again.
    check();
    return store.subscribe(check);
  }, [store]);
  return picked;
}

/** The page's stores, shared by every screen. */
export interface Stores {
  catalog: CatalogStore;
  playback: PlaybackStore;
  management: ManagementStore;
}
/**
 * The page's stores. main.tsx provides them before it renders, and a test or
 * the preview harness provides fixtures. One page has one set, so screens
 * read them here rather than through a context.
 */
export let stores: Stores;
export const provideStores = (next: Stores) => {
  stores = next;
};
