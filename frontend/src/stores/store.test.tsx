import { act, cleanup, render, screen } from "@testing-library/preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useEffect } from "preact/hooks";
import type { ManagementState } from "./management";
import { createStore, useStore } from "./store";

afterEach(cleanup);

describe("createStore", () => {
  it("holds a value and tells each listener after every set", () => {
    const store = createStore({ count: 1 });
    const first = vi.fn();
    const second = vi.fn();
    const stop = store.subscribe(first);
    store.subscribe(second);
    const next = { count: 2 };
    store.set(next);
    expect(store.get()).toBe(next);
    expect(first).toHaveBeenCalledOnce();
    expect(second).toHaveBeenCalledOnce();
    // The same value set again is still a set.
    store.set(next);
    expect(first).toHaveBeenCalledTimes(2);
    stop();
    store.set({ count: 3 });
    expect(first).toHaveBeenCalledTimes(2);
    expect(second).toHaveBeenCalledTimes(3);
  });

  it("gives the management store nothing until a host publishes", () => {
    const store = createStore<ManagementState>({});
    expect(store.get()).toEqual({});
    const onAddCamera = vi.fn();
    store.set({ onAddCamera });
    expect(store.get().onAddCamera).toBe(onAddCamera);
  });
});

describe("useStore", () => {
  it("renders the store's value and renders again when it changes", () => {
    const store = createStore({ name: "Porch", count: 0 });
    function Name() {
      const { name } = useStore(store);
      return <p>{name}</p>;
    }
    render(<Name />);
    expect(screen.getByText("Porch")).toBeTruthy();
    act(() => store.set({ name: "Garage", count: 0 }));
    expect(screen.getByText("Garage")).toBeTruthy();
  });

  it("renders a selection only when what it picks changes", () => {
    const store = createStore({ name: "Porch", count: 0 });
    const renders = vi.fn();
    function Name() {
      const name = useStore(store, (value) => value.name);
      renders(name);
      return <p>{name}</p>;
    }
    render(<Name />);
    act(() => store.set({ name: "Porch", count: 1 }));
    act(() => store.set({ name: "Porch", count: 2 }));
    expect(renders).toHaveBeenCalledTimes(1);
    act(() => store.set({ name: "Garage", count: 2 }));
    expect(renders).toHaveBeenLastCalledWith("Garage");
    expect(renders).toHaveBeenCalledTimes(2);
  });

  it("catches a change made between the render and the subscription", () => {
    const store = createStore("first");
    function Value() {
      return <p>{useStore(store)}</p>;
    }
    // A sibling's effect runs before the reader subscribes.
    function Writer() {
      useEffect(() => store.set("second"), []);
      return null;
    }
    render(
      <>
        <Writer />
        <Value />
      </>,
    );
    expect(screen.getByText("second")).toBeTruthy();
  });

  it("stops listening once the component unmounts", () => {
    const store = createStore(0);
    const { subscribe } = store;
    let listening = 0;
    store.subscribe = (listener) => {
      listening++;
      const stop = subscribe(listener);
      return () => {
        listening--;
        stop();
      };
    };
    function Value() {
      return <p>{useStore(store)}</p>;
    }
    const view = render(<Value />);
    expect(listening).toBe(1);
    act(() => view.unmount());
    expect(listening).toBe(0);
  });
});
