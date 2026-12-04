import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/preact";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FixtureApp as App } from "./stores/fixtures";
import type { ViewerInput } from "./stores/playback";
import type {
  CameraList,
  CameraSummary,
  ErrorBody,
  State,
  StreamRef,
} from "./services/contracts";
import { errorCopy } from "./services/copy";
import type { PreviewSource } from "./components/tile-preview";
import samples from "../../data/api/examples.json";

afterEach(() => {
  cleanup();
  // The rail's open or collapsed choice is kept on the device.
  localStorage.clear();
});
const catalog: CameraList = {
  cameras: [
    {
      ...samples.catalog.cameras[0]!,
      availability: "idle",
      streams: [
        ...samples.catalog.cameras[0]!.streams,
        {
          id: "compact",
          name: "Compact",
          capabilities: { video: true, audio: false },
        },
      ],
    },
    { ...samples.catalog.cameras[1]!, availability: "playing" },
  ],
};
function input(state: State = "playing"): ViewerInput {
  return {
    selection: { camera_id: "room1", stream_id: "default" },
    status: { stream_id: "default", state, viewers: null, observed_at: null },
    presentation: {
      state,
      controls: {
        audio: { enabled: true },
        fullscreen: { enabled: true },
        pip: { enabled: true },
      },
      actions: {
        onPlay: vi.fn(),
        onPause: vi.fn(),
        onStop: vi.fn(),
        onMute: vi.fn(),
        onRetry: vi.fn(),
        onFullscreen: vi.fn(),
        onPictureInPicture: vi.fn(),
      },
    },
  };
}

describe("camera selection and scope", () => {
  it("shows the published catalog, supported streams and exactly one player", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<App catalog={catalog} onSelect={onSelect} />);
    expect(document.querySelectorAll("video")).toHaveLength(1);
    expect(
      screen
        .getByRole("combobox", { name: "Stream" })
        .querySelectorAll("option"),
    ).toHaveLength(2);
    await user.selectOptions(screen.getByLabelText("Stream"), "compact");
    await waitFor(() =>
      expect(onSelect).toHaveBeenLastCalledWith({
        camera_id: "room1",
        stream_id: "compact",
      }),
    );
    await user.click(screen.getByRole("link", { name: /Room 2/ }));
    await waitFor(() =>
      expect(onSelect).toHaveBeenLastCalledWith({
        camera_id: "room2",
        stream_id: "default",
      }),
    );
    expect(document.querySelectorAll("video")).toHaveLength(1);
    expect(screen.getByText("This stream has no audio.")).toBeTruthy();
    // A camera with one stream has no stream to choose.
    expect(screen.queryByLabelText("Stream")).toBeNull();
  });

  it("resets video, mute and action feedback when switching streams or cameras", async () => {
    const user = userEvent.setup();
    const viewer = input();
    viewer.presentation.actions!.onFullscreen = () =>
      Promise.reject(new Error("private detail"));
    const { rerender } = render(<App catalog={catalog} viewer={viewer} />);
    const firstVideo = document.querySelector("video");
    await user.click(screen.getByRole("button", { name: "Unmute" }));
    expect(viewer.presentation.actions!.onMute).toHaveBeenCalledWith(false);
    // The label names the next action; there is no pressed state to misread.
    expect(
      screen.getByRole("button", { name: "Mute" }).hasAttribute("aria-pressed"),
    ).toBe(false);
    await user.click(screen.getByRole("button", { name: "Fullscreen" }));
    expect(
      await screen.findByText(
        "Fullscreen could not be completed. Please try again.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/private detail/)).toBeNull();
    await user.selectOptions(screen.getByLabelText("Stream"), "compact");
    expect(document.querySelector("video")).not.toBe(firstVideo);
    expect(document.querySelector("video")!.muted).toBe(true);
    expect(screen.queryByText(/Fullscreen could not/)).toBeNull();
    expect(screen.getByText("Getting ready")).toBeTruthy();
    const compact = document.querySelector("video");
    await user.click(screen.getByRole("link", { name: /Room 2/ }));
    expect(document.querySelector("video")).not.toBe(compact);
    rerender(<App catalog={{ cameras: [] }} viewer={viewer} />);
    expect(document.querySelector("video")).toBeNull();
  });

  it("removes camera details and player when permission is denied", () => {
    const { rerender } = render(<App catalog={catalog} viewer={input()} />);
    rerender(
      <App catalog={catalog} error={samples.denied.error as ErrorBody} />,
    );
    expect(screen.getByRole("alert").textContent).toContain("You don't have access");
    expect(screen.queryByText("Room 1")).toBeNull();
    expect(document.querySelector("video")).toBeNull();
  });

  it("falls back safely when the selected camera disappears and ignores mismatched observations", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<App catalog={catalog} viewer={input()} />);
    await user.click(screen.getByRole("link", { name: /Room 2/ }));
    expect(screen.getByText("Getting ready")).toBeTruthy();
    rerender(
      <App catalog={{ cameras: [catalog.cameras[0]!] }} viewer={input()} />,
    );
    expect(screen.getByRole("heading", { name: "Room 1" })).toBeTruthy();
    const viewer = input();
    viewer.status = {
      stream_id: "wrong-stream",
      state: "playing",
      viewers: 99,
      observed_at: null,
    };
    rerender(<App catalog={catalog} viewer={viewer} />);
    expect(screen.queryByText("99")).toBeNull();
  });
});

it("reports initial selection, catalog removal and denied scope to the integration owner", async () => {
  const onSelect = vi.fn();
  const { rerender } = render(<App catalog={catalog} onSelect={onSelect} />);
  await waitFor(() =>
    expect(onSelect).toHaveBeenLastCalledWith({
      camera_id: "room1",
      stream_id: "default",
    }),
  );
  rerender(
    <App catalog={{ cameras: [catalog.cameras[1]!] }} onSelect={onSelect} />,
  );
  await waitFor(() =>
    expect(onSelect).toHaveBeenLastCalledWith({
      camera_id: "room2",
      stream_id: "default",
    }),
  );
  rerender(
    <App
      catalog={catalog}
      error={samples.denied.error as ErrorBody}
      onSelect={onSelect}
    />,
  );
  await waitFor(() => expect(onSelect).toHaveBeenLastCalledWith(undefined));
});

describe("states and controls", () => {
  it.each([
    "unknown",
    "idle",
    "connecting",
    "playing",
    "reconnecting",
    "closing",
    "closed",
    "offline",
    "failed",
  ] as const)("presents %s without adding players", (state) => {
    render(<App catalog={catalog} viewer={input(state)} />);
    expect(document.querySelectorAll("video")).toHaveLength(1);
    expect(document.querySelector(".stage-status")!.textContent).toBeTruthy();
  });

  it("handles empty, loading and cameras without streams", () => {
    const { rerender } = render(<App catalog={samples.empty_catalog} />);
    expect(
      screen.getByRole("heading", { name: "No cameras yet" }),
    ).toBeTruthy();
    rerender(<App catalog={catalog} loading />);
    expect(
      screen.getByRole("heading", { name: "Loading cameras" }),
    ).toBeTruthy();
    expect(screen.queryByText("Room 1")).toBeNull();
    rerender(
      <App
        catalog={{
          cameras: [
            {
              id: "none",
              name: "No profiles",
              availability: "unknown",
              streams: [],
            },
          ],
        }}
      />,
    );
    expect(screen.queryByRole("link", { name: /No profiles/ })).toBeNull();
    expect(
      screen.getByText("No profiles").closest("[aria-disabled='true']"),
    ).toBeTruthy();
    expect(
      screen.getByRole("heading", { name: "No supported streams" }),
    ).toBeTruthy();
    expect(document.querySelector("video")).toBeNull();
  });

  it("distinguishes unknown observations from zero", () => {
    const viewer = input("idle");
    // A manager, who sees how many watch.
    const add = vi.fn();
    const { rerender } = render(<App catalog={catalog} viewer={viewer} onAddCamera={add} />);
    const details = () => screen.getByRole("banner").textContent;
    // Nothing is said about viewers or freshness until the server answers.
    expect(details()).not.toMatch(/watching|update/i);
    viewer.status = {
      stream_id: "default",
      state: "idle",
      viewers: 0,
      observed_at: "2026-11-14T14:30:00Z",
    };
    viewer.statusAt = performance.now();
    rerender(<App catalog={catalog} viewer={{ ...viewer }} onAddCamera={add} />);
    expect(screen.getByText("No one watching")).toBeTruthy();
    expect(screen.getByText("Updated just now")).toBeTruthy();
    // A count observed before this page connected still includes it.
    const playing = input();
    rerender(
      <App
        catalog={catalog}
        viewer={{ ...playing, status: viewer.status, statusAt: viewer.statusAt }}
        onAddCamera={add}
      />,
    );
    expect(screen.getByText("Only you watching")).toBeTruthy();
    rerender(
      <App
        catalog={catalog}
        viewer={{
          ...playing,
          status: { ...viewer.status, viewers: 3 },
          statusAt: viewer.statusAt,
        }}
        onAddCamera={add}
      />,
    );
    expect(screen.getByText("3 watching")).toBeTruthy();
    // An answer for another stream is not this stream's update.
    rerender(
      <App
        catalog={catalog}
        viewer={{
          ...viewer,
          status: { ...viewer.status, stream_id: "compact" },
        }}
        onAddCamera={add}
      />,
    );
    expect(details()).not.toMatch(/watching|update/i);
  });

  it("names the camera above the video, with its viewers and settings for managers", () => {
    const viewer = input();
    viewer.status = { ...viewer.status!, viewers: 2, observed_at: "2026-11-14T14:30:00Z" };
    viewer.statusAt = performance.now();
    const { rerender } = render(<App catalog={catalog} viewer={viewer} />);
    const strip = () => within(screen.getByRole("banner"));
    // The strip, the video, then the panel, in the order a phone shows them.
    expect([...document.querySelector(".app")!.children].map((child) => child.localName)).toEqual([
      "header",
      "main",
      "nav",
      "dialog",
      "p",
    ]);
    expect(strip().getByRole("heading", { level: 1 }).textContent).toBe("Room 1");
    expect(screen.getByRole("banner").querySelector(".pill")!.textContent).toBe("Live");
    expect(strip().getByText("Updated just now")).toBeTruthy();
    // How many watch is for those who manage cameras; everyone gets the
    // camera's page.
    expect(screen.getByRole("banner").textContent).not.toMatch(/watching/);
    expect(strip().getByRole("link", { name: "Camera details" }).getAttribute("href")).toBe(
      "/cameras/room1",
    );
    rerender(<App catalog={catalog} viewer={viewer} onAddCamera={vi.fn()} />);
    expect(strip().getByText("2 watching")).toBeTruthy();
    expect(strip().getByRole("link", { name: "Camera settings" }).getAttribute("href")).toBe(
      "/cameras/room1",
    );
    // Single and Wall come with a second camera.
    expect(within(strip().getByRole("navigation", { name: "View" })).getAllByRole("link")).toHaveLength(2);
    rerender(<App catalog={{ cameras: [catalog.cameras[0]!] }} viewer={viewer} onAddCamera={vi.fn()} />);
    expect(strip().queryByRole("navigation", { name: "View" })).toBeNull();
    expect(strip().getByRole("link", { name: "Camera settings" })).toBeTruthy();
  });

  it("explains unsupported controls and invokes only supported callbacks", async () => {
    const user = userEvent.setup();
    const viewer = input();
    viewer.presentation.controls!.pip = {
      enabled: false,
      reason: "Picture in picture is not supported by this browser.",
    };
    render(<App catalog={catalog} viewer={viewer} />);
    // Unavailable controls stay focusable, so the reason is reachable by
    // keyboard and touch, not hover alone.
    const pip = screen.getByRole("button", { name: "Picture in picture" });
    expect(pip.getAttribute("aria-disabled")).toBe("true");
    expect(
      document.getElementById(pip.getAttribute("aria-describedby")!)!
        .textContent,
    ).toBe("Picture in picture is not supported by this browser.");
    await user.click(pip);
    expect(
      viewer.presentation.actions!.onPictureInPicture,
    ).not.toHaveBeenCalled();
    expect(document.querySelector(".player-hint")!.textContent).toBe(
      "Picture in picture is not supported by this browser.",
    );
    await user.click(screen.getByRole("button", { name: "Fullscreen" }));
    expect(viewer.presentation.actions!.onFullscreen).toHaveBeenCalledOnce();
  });

  it("gates retry by the published error and prevents concurrent clicks", async () => {
    let finish!: () => void;
    const viewer = input("failed");
    const retry = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    viewer.presentation.actions!.onRetry = retry;
    viewer.presentation.error = {
      code: "backend_unavailable",
      message: "never render this",
      retryable: true,
    };
    const { rerender } = render(<App catalog={catalog} viewer={viewer} />);
    expect(screen.getByText(errorCopy.backend_unavailable.title)).toBeTruthy();
    const button = screen.getByRole<HTMLButtonElement>("button", {
      name: "Try again",
    });
    button.focus();
    await userEvent.setup().keyboard("{Enter}");
    expect(retry).toHaveBeenCalledOnce();
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(retry).toHaveBeenCalledOnce();
    finish();
    await waitFor(() => expect(button.disabled).toBe(false));
    viewer.presentation.error = samples.offline_status.streams[0]!
      .error as ErrorBody;
    rerender(<App catalog={catalog} viewer={{ ...viewer }} />);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(
      screen.getByText("Trying again from this page won't fix this."),
    ).toBeTruthy();
    expect(screen.queryByText("never render this")).toBeNull();
  });

  it("discards late action failures after selection changes", async () => {
    let reject!: (error: Error) => void;
    const viewer = input();
    viewer.presentation.actions!.onFullscreen = () =>
      new Promise<void>((_, fail) => {
        reject = fail;
      });
    render(<App catalog={catalog} viewer={viewer} />);
    fireEvent.click(screen.getByRole("button", { name: "Fullscreen" }));
    fireEvent.click(screen.getByRole("link", { name: /Room 2/ }));
    reject(new Error("old view"));
    await waitFor(() =>
      expect(screen.queryByText(/Fullscreen could not/)).toBeNull(),
    );
    expect(screen.getByText("Getting ready")).toBeTruthy();
  });

  it.each(Object.keys(errorCopy) as (keyof typeof errorCopy)[])(
    "projects %s without raw details",
    (code) => {
      const viewer = input("failed");
      viewer.presentation.error = {
        code,
        message: "rtsp://secret:password@camera-private",
        retryable: false,
      };
      render(<App catalog={catalog} viewer={viewer} />);
      expect(screen.getByText(errorCopy[code].title)).toBeTruthy();
      expect(document.body.textContent).not.toContain("secret:password");
    },
  );
});

it("offers a fresh page after lost session ownership, without retrying cleanup forever", () => {
  const viewer = input("failed");
  viewer.presentation.error = { code: "cleanup_incomplete", message: "", retryable: false };
  viewer.presentation.reloadRequired = true;
  render(<App catalog={catalog} viewer={viewer} />);
  // Reload keeps the selected view instead of returning to the first camera.
  expect(screen.getByRole("link", { name: "Reload page" }).getAttribute("href")).toBe("/live?camera=room1");
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  expect(screen.getByText("This view needs a reload")).toBeTruthy();
  // Another camera would meet the same unreleased session.
  expect(
    screen.queryByRole("button", { name: "Choose another camera" }),
  ).toBeNull();
  expect(document.querySelector(".error-details code")!.textContent).toBe(
    "cleanup_incomplete",
  );
});

describe("addressable views and tab state", () => {
  it("opens the linked camera and stream, and falls back silently", async () => {
    const cases: [Partial<StreamRef>, StreamRef][] = [
      [
        { camera_id: "room1", stream_id: "compact" },
        { camera_id: "room1", stream_id: "compact" },
      ],
      [{ camera_id: "room2" }, { camera_id: "room2", stream_id: "default" }],
      [
        { camera_id: "room2", stream_id: "missing" },
        { camera_id: "room2", stream_id: "default" },
      ],
      [
        { camera_id: "missing", stream_id: "compact" },
        { camera_id: "room1", stream_id: "default" },
      ],
    ];
    for (const [link, expected] of cases) {
      const onSelect = vi.fn();
      const view = render(
        <App catalog={catalog} initialSelection={link} onSelect={onSelect} />,
      );
      await waitFor(() => expect(onSelect).toHaveBeenLastCalledWith(expected));
      expect(onSelect).toHaveBeenCalledOnce();
      view.unmount();
    }
  });

  it("renders camera rows as links that switch in place on a plain click", async () => {
    const onSelect = vi.fn();
    render(<App catalog={catalog} onSelect={onSelect} />);
    const room2 = screen.getByRole("link", { name: /Room 2/ });
    expect(
      screen.getByRole("link", { name: /Room 1/ }).getAttribute("aria-current"),
    ).toBe("page");
    expect(room2.getAttribute("href")).toBe("/live?camera=room2");
    // A modified click keeps the browser's new-tab behavior.
    let followed = false;
    const observe = (event: Event) => {
      followed = !event.defaultPrevented;
      event.preventDefault();
    };
    document.addEventListener("click", observe);
    fireEvent.click(room2, { metaKey: true });
    document.removeEventListener("click", observe);
    expect(followed).toBe(true);
    expect(onSelect).not.toHaveBeenCalledWith({
      camera_id: "room2",
      stream_id: "default",
    });
    expect(fireEvent.click(room2)).toBe(false);
    await waitFor(() =>
      expect(onSelect).toHaveBeenLastCalledWith({
        camera_id: "room2",
        stream_id: "default",
      }),
    );
    expect(room2.getAttribute("aria-current")).toBe("page");
  });

  it("shows the view in the tab title and favicon", () => {
    const icon = () =>
      decodeURIComponent(
        document
          .querySelector<HTMLLinkElement>('link[rel~="icon"]')!
          .getAttribute("href")!,
      );
    const viewer = input();
    const { rerender } = render(<App catalog={catalog} viewer={viewer} />);
    expect(document.title).toBe("Room 1 · Live · camstream");
    expect(icon()).toContain("favicon-live");
    rerender(
      <App
        catalog={catalog}
        viewer={{
          ...viewer,
          presentation: { ...viewer.presentation, paused: true },
        }}
      />,
    );
    expect(document.title).toBe("Room 1 · Paused · camstream");
    expect(icon()).toContain("favicon-idle");
    rerender(<App catalog={catalog} />);
    expect(document.title).toBe("Room 1 · camstream");
    rerender(
      <App catalog={catalog} error={samples.denied.error as ErrorBody} />,
    );
    expect(document.title).toBe("camstream");
    expect(icon()).toContain("favicon-danger");
  });

  it("shows the app icon at the top of the rail", () => {
    render(<App catalog={catalog} viewer={input()} />);
    const mark = screen.getByRole("navigation", { name: "Main" }).firstElementChild!;
    expect(mark.getAttribute("src")).toContain("app-icon");
    expect(mark.getAttribute("alt")).toBe("");
  });

  it("offers Play when live video is paused", async () => {
    const user = userEvent.setup();
    const viewer = input();
    const onPlay = vi.fn();
    viewer.presentation.paused = true;
    viewer.presentation.actions!.onPlay = onPlay;
    const { rerender } = render(<App catalog={catalog} viewer={viewer} />);
    expect(document.querySelector(".stage-status")!.textContent).toBe("Paused");
    expect(screen.getByRole("heading", { name: "Paused" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Play video" }));
    expect(onPlay).toHaveBeenCalledOnce();
    // Video resumes and the prompt goes away; focus stays in the player.
    rerender(
      <App
        catalog={catalog}
        viewer={{
          ...viewer,
          presentation: { ...viewer.presentation, paused: false },
        }}
      />,
    );
    expect(document.activeElement).toBe(
      document.querySelector("section.player"),
    );
  });

  it("offers Play when video paused across a brief reconnect", () => {
    const viewer = input("reconnecting");
    viewer.presentation.paused = true;
    viewer.presentation.actions!.onPlay = vi.fn();
    render(<App catalog={catalog} viewer={viewer} />);
    expect(document.querySelector(".stage-status")!.textContent).toBe("Paused");
    expect(screen.getByRole("heading", { name: "Paused" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Reconnecting…" })).toBeNull();
    expect(document.querySelector(".player-notice")).toBeNull();
    expect(screen.getByRole("button", { name: "Play video" })).toBeTruthy();
    expect(document.querySelector("video")!.getAttribute("aria-busy")).toBe(
      "false",
    );
    expect(document.title).toBe("Room 1 · Paused · camstream");
  });

  it("fullscreens the player root and labels the way back", async () => {
    const user = userEvent.setup();
    const viewer = input();
    render(<App catalog={catalog} viewer={viewer} />);
    const root = document.querySelector<HTMLElement>("main")!;
    const player = document.querySelector<HTMLElement>("section.player")!;
    expect(root.contains(player)).toBe(true);
    await user.click(screen.getByRole("button", { name: "Fullscreen" }));
    // The root outlives camera switches, so fullscreen survives them.
    expect(viewer.presentation.actions!.onFullscreen).toHaveBeenCalledWith(
      root,
    );
    Object.defineProperty(document, "fullscreenElement", {
      configurable: true,
      value: root,
    });
    try {
      fireEvent(document, new Event("fullscreenchange"));
      expect(
        screen.getByRole("button", { name: "Exit fullscreen" }),
      ).toBeTruthy();
      expect(player.hasAttribute("data-fullscreen")).toBe(true);
      fireEvent.keyDown(document.body, { key: "]" });
      await waitFor(() =>
        expect(document.querySelector("section.player")).not.toBe(player),
      );
      expect(
        document
          .querySelector("section.player")!
          .hasAttribute("data-fullscreen"),
      ).toBe(true);
    } finally {
      Reflect.deleteProperty(document, "fullscreenElement");
    }
  });

  it("keeps the selected stream in the reload address", () => {
    const viewer = input("failed");
    viewer.selection = { camera_id: "room1", stream_id: "compact" };
    viewer.presentation.error = {
      code: "cleanup_incomplete",
      message: "",
      retryable: false,
    };
    viewer.presentation.reloadRequired = true;
    render(
      <App
        catalog={catalog}
        viewer={viewer}
        initialSelection={{ camera_id: "room1", stream_id: "compact" }}
      />,
    );
    expect(
      screen.getByRole("link", { name: "Reload page" }).getAttribute("href"),
    ).toBe("/live?camera=room1&stream=compact");
  });
});

describe("video-first shell", () => {
  const paused = (viewer: ViewerInput): ViewerInput => ({
    ...viewer,
    presentation: { ...viewer.presentation, paused: true },
  });

  it("hides the controls during playback until the pointer, a tap or focus returns", () => {
    vi.useFakeTimers();
    try {
      const viewer = input();
      const { rerender } = render(<App catalog={catalog} viewer={viewer} />);
      const player = document.querySelector<HTMLElement>("section.player")!;
      const video = player.querySelector("video")!;
      const idle = () => player.hasAttribute("data-idle");
      act(() => {
        vi.advanceTimersByTime(2900);
      });
      expect(idle()).toBe(false);
      act(() => {
        vi.advanceTimersByTime(200);
      });
      expect(idle()).toBe(true);
      fireEvent.pointerMove(player, { pointerType: "mouse" });
      expect(idle()).toBe(false);
      act(() => {
        vi.advanceTimersByTime(3000);
      });
      expect(idle()).toBe(true);
      // A tap shows them; a tap on the video while they show hides them.
      fireEvent.pointerUp(video, { pointerType: "touch" });
      expect(idle()).toBe(false);
      fireEvent.pointerUp(video, { pointerType: "touch" });
      expect(idle()).toBe(true);
      fireEvent.focus(screen.getByRole("button", { name: "Stop" }));
      expect(idle()).toBe(false);
      // Anything that waits on the viewer keeps them in view.
      rerender(<App catalog={catalog} viewer={paused(viewer)} />);
      act(() => {
        vi.advanceTimersByTime(10000);
      });
      expect(idle()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops the view, frees the slot and offers Play", async () => {
    const user = userEvent.setup();
    const viewer = input();
    const actions = viewer.presentation.actions!;
    const { rerender } = render(<App catalog={catalog} viewer={viewer} />);
    await user.click(screen.getByRole("button", { name: "Stop" }));
    expect(actions.onStop).toHaveBeenCalledOnce();
    rerender(
      <App
        catalog={catalog}
        viewer={{
          ...viewer,
          presentation: { ...viewer.presentation, state: "closed" },
        }}
      />,
    );
    expect(screen.getByRole("heading", { name: "Video stopped" })).toBeTruthy();
    expect(
      screen.getByText("Your viewer slot is free. Play to watch again."),
    ).toBeTruthy();
    expect(document.querySelector(".stage-status")!.textContent).toBe("Stopped");
    expect(document.title).toBe("Room 1 · Stopped · camstream");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    const stop = screen.getByRole("button", { name: "Stop" });
    expect(stop.getAttribute("aria-disabled")).toBe("true");
    await user.click(stop);
    expect(actions.onStop).toHaveBeenCalledOnce();
    expect(document.querySelector(".player-hint")!.textContent).toBe(
      "Nothing is playing.",
    );
    // Play starts a new session; nothing restarts on its own.
    await user.click(screen.getByRole("button", { name: "Play video" }));
    expect(actions.onRetry).toHaveBeenCalledOnce();
    await user.click(screen.getByRole("button", { name: "Play" }));
    expect(actions.onRetry).toHaveBeenCalledTimes(2);
    expect(actions.onPlay).not.toHaveBeenCalled();
  });

  it("plays and pauses from the toolbar and explains when it cannot", async () => {
    const user = userEvent.setup();
    const viewer = input();
    const actions = viewer.presentation.actions!;
    const { rerender } = render(<App catalog={catalog} viewer={viewer} />);
    await user.click(screen.getByRole("button", { name: "Pause" }));
    expect(actions.onPause).toHaveBeenCalledOnce();
    rerender(<App catalog={catalog} viewer={paused(viewer)} />);
    await user.click(screen.getByRole("button", { name: "Play" }));
    expect(actions.onPlay).toHaveBeenCalledOnce();
    rerender(<App catalog={catalog} viewer={input("connecting")} />);
    const play = screen.getByRole("button", { name: "Play" });
    expect(play.getAttribute("aria-disabled")).toBe("true");
    await user.click(play);
    expect(document.querySelector(".player-hint")!.textContent).toBe(
      "Available while video is connected.",
    );
  });

  it("drives the player and the camera list from the keyboard", async () => {
    const viewer = input();
    const actions = viewer.presentation.actions!;
    const onSelect = vi.fn();
    render(<App catalog={catalog} viewer={viewer} onSelect={onSelect} />);
    // The player runs one action at a time; wait for each to finish.
    const press = async (
      key: string,
      init: KeyboardEventInit = {},
      target: Element = document.body,
    ) => {
      fireEvent.keyDown(target, { key, ...init });
      await waitFor(() =>
        expect(document.querySelector(".player-hint")!.textContent).toBe(""),
      );
    };
    await press("m");
    expect(actions.onMute).toHaveBeenCalledWith(false);
    await press("f");
    expect(actions.onFullscreen).toHaveBeenCalledWith(
      document.querySelector("main"),
    );
    await press("p");
    expect(actions.onPictureInPicture).toHaveBeenCalledOnce();
    await press(" ");
    expect(actions.onPause).toHaveBeenCalledOnce();
    await press("s");
    expect(actions.onStop).toHaveBeenCalledOnce();
    // Browser shortcuts and focused fields keep their keys.
    await press("f", { metaKey: true });
    await press("m", {}, screen.getByLabelText("Stream"));
    expect(actions.onFullscreen).toHaveBeenCalledOnce();
    expect(actions.onMute).toHaveBeenCalledOnce();
    const room = (camera_id: string) => ({ camera_id, stream_id: "default" });
    await press("]");
    await waitFor(() => expect(onSelect).toHaveBeenLastCalledWith(room("room2")));
    await press("1");
    await waitFor(() => expect(onSelect).toHaveBeenLastCalledWith(room("room1")));
    await press("[");
    await waitFor(() => expect(onSelect).toHaveBeenLastCalledWith(room("room2")));
    await press("?");
    await screen.findByRole("dialog", { name: "Keyboard shortcuts" }, { timeout: 3000 });
    const help = document.querySelector("dialog[aria-labelledby='shortcuts-title']")!;
    expect(help.hasAttribute("open")).toBe(true);
    // An open dialog keeps every key.
    await press("1");
    expect(onSelect).toHaveBeenLastCalledWith(room("room2"));
  });

  it("retries from the keyboard only when the view offers it", async () => {
    const viewer = input("failed");
    viewer.presentation.error = {
      code: "media_connection_failed",
      message: "",
      retryable: true,
    };
    const { rerender } = render(<App catalog={catalog} viewer={viewer} />);
    fireEvent.keyDown(document.body, { key: "r" });
    await act(async () => {});
    expect(viewer.presentation.actions!.onRetry).toHaveBeenCalledOnce();
    const playing = input();
    rerender(<App catalog={catalog} viewer={playing} />);
    fireEvent.keyDown(document.body, { key: "r" });
    expect(playing.presentation.actions!.onRetry).not.toHaveBeenCalled();
  });

  it("toggles fullscreen when the video is double-clicked", () => {
    const viewer = input();
    render(<App catalog={catalog} viewer={viewer} />);
    fireEvent.dblClick(screen.getByRole("button", { name: "Stop" }));
    expect(viewer.presentation.actions!.onFullscreen).not.toHaveBeenCalled();
    fireEvent.dblClick(document.querySelector("video")!);
    expect(viewer.presentation.actions!.onFullscreen).toHaveBeenCalledWith(
      document.querySelector("main"),
    );
  });

  it("collapses the rail to icons and keeps every name and status available", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<App catalog={catalog} />);
    const title = (name: RegExp) =>
      screen.getByRole("link", { name }).getAttribute("title");
    const toggle = screen.getByRole("button", { name: "Camera list" });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(title(/Room 2/)).toBeNull();
    await user.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(document.querySelector(".app")!.getAttribute("data-rail")).toBe(
      "collapsed",
    );
    // The tooltip adds the status the open rail would show, so a dimmed
    // icon says why.
    expect(title(/Room 1/)).toBe("Room 1");
    expect(title(/Room 2/)).toBe("Room 2 · Live");
    const [room1, room2] = catalog.cameras;
    rerender(
      <App
        catalog={{
          cameras: [room1!, { ...room2!, availability: "failed" }],
        }}
      />,
    );
    expect(title(/Room 2/)).toBe("Room 2 · Unavailable");
  });

  it("opens the camera sheet from the player and closes it on a choice", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<App catalog={catalog} viewer={input()} onSelect={onSelect} />);
    const sheet = document.querySelector<HTMLElement>(".camera-sheet")!;
    expect(sheet.querySelectorAll("a")).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "Cameras" }));
    expect(sheet.hasAttribute("open")).toBe(true);
    await user.click(within(sheet).getByRole("link", { name: /Room 2/ }));
    await waitFor(() =>
      expect(onSelect).toHaveBeenLastCalledWith({
        camera_id: "room2",
        stream_id: "default",
      }),
    );
    expect(sheet.hasAttribute("open")).toBe(false);
    expect(sheet.querySelectorAll("a")).toHaveLength(0);
    // The button that opened the sheet left with the old player.
    expect(document.activeElement).toBe(document.querySelector("main"));
  });

  it("keeps focus in the viewer when a key switches cameras from a control", async () => {
    const onSelect = vi.fn();
    render(<App catalog={catalog} viewer={input()} onSelect={onSelect} />);
    screen.getByRole("button", { name: "Stop" }).focus();
    fireEvent.keyDown(document.activeElement!, { key: "]" });
    await waitFor(() =>
      expect(onSelect).toHaveBeenLastCalledWith({
        camera_id: "room2",
        stream_id: "default",
      }),
    );
    expect(document.activeElement).toBe(document.querySelector("main"));
  });

  it("shows a skeleton of the same layout while cameras load", () => {
    render(<App catalog={catalog} loading />);
    const stage = document.querySelector<HTMLElement>(".stage-skeleton")!;
    expect(stage.getAttribute("aria-busy")).toBe("true");
    expect(
      within(stage).getByRole("heading", { name: "Loading cameras" }),
    ).toBeTruthy();
    expect(document.querySelectorAll(".row-skeleton").length).toBeGreaterThan(0);
    expect(screen.queryByRole("link", { name: /Room/ })).toBeNull();
    expect(document.querySelector("video")).toBeNull();
  });
});

describe("controls while a view connects", () => {
  const connecting = (viewer: ViewerInput): ViewerInput => ({
    ...viewer,
    presentation: { ...viewer.presentation, state: "connecting" },
  });

  it("lets Stop end a Play that is still connecting", async () => {
    const user = userEvent.setup();
    const viewer = input("closed");
    const actions = viewer.presentation.actions!;
    let fail!: (reason: unknown) => void;
    actions.onRetry = vi.fn(
      () =>
        new Promise<void>((_, reject) => {
          fail = reject;
        }),
    );
    const { rerender } = render(<App catalog={catalog} viewer={viewer} />);
    await user.click(screen.getByRole("button", { name: "Play video" }));
    expect(actions.onRetry).toHaveBeenCalledOnce();
    // The controller publishes connecting while the retry is still pending.
    rerender(<App catalog={catalog} viewer={connecting(viewer)} />);
    const stop = screen.getByRole("button", { name: "Stop" });
    expect(stop.getAttribute("aria-disabled")).toBeNull();
    await user.click(stop);
    expect(actions.onStop).toHaveBeenCalledOnce();
    // The superseded Play reports nothing and leaves nothing pending.
    await act(async () => fail(new Error("superseded")));
    expect(document.querySelector(".player-hint")!.textContent).toBe("");
  });

  it("moves focus to the player when its control goes away, and not later", async () => {
    const user = userEvent.setup();
    const viewer = input("closed");
    let finish!: () => void;
    viewer.presentation.actions!.onRetry = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const { rerender } = render(<App catalog={catalog} viewer={viewer} />);
    await user.click(screen.getByRole("button", { name: "Play video" }));
    rerender(<App catalog={catalog} viewer={connecting(viewer)} />);
    expect(document.activeElement).toBe(
      document.querySelector("section.player"),
    );
    // Focus moved elsewhere stays there when the slow Play completes.
    const streamSelect = screen.getByLabelText("Stream");
    streamSelect.focus();
    await act(async () => finish());
    expect(document.activeElement).toBe(streamSelect);
  });

  it("keeps focus in the player when Try again starts connecting", async () => {
    const user = userEvent.setup();
    const viewer = input("failed");
    viewer.presentation.error = {
      code: "media_connection_failed",
      message: "",
      retryable: true,
    };
    const { rerender } = render(<App catalog={catalog} viewer={viewer} />);
    await user.click(screen.getByRole("button", { name: "Try again" }));
    rerender(<App catalog={catalog} viewer={input("connecting")} />);
    expect(document.activeElement).toBe(
      document.querySelector("section.player"),
    );
  });

  it("marks only the video busy, so messages and hints are announced", () => {
    render(<App catalog={catalog} viewer={input("connecting")} />);
    expect(document.querySelector("video")!.getAttribute("aria-busy")).toBe(
      "true",
    );
    expect(document.querySelectorAll("[role='status']").length).toBeGreaterThan(
      1,
    );
    expect(
      document.querySelector("[aria-busy='true'] [role='status']"),
    ).toBeNull();
  });

  it("ignores held keys", async () => {
    const viewer = input();
    const onSelect = vi.fn();
    render(<App catalog={catalog} viewer={viewer} onSelect={onSelect} />);
    await waitFor(() => expect(onSelect).toHaveBeenCalled());
    onSelect.mockClear();
    fireEvent.keyDown(document.body, { key: " ", repeat: true });
    fireEvent.keyDown(document.body, { key: "]", repeat: true });
    await act(async () => {});
    expect(viewer.presentation.actions!.onPause).not.toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("starts a stopped view with R and says when there is nothing to retry", async () => {
    const viewer = input();
    const { rerender } = render(<App catalog={catalog} viewer={viewer} />);
    fireEvent.keyDown(document.body, { key: "r" });
    await act(async () => {});
    expect(document.querySelector(".player-hint")!.textContent).toBe(
      "Nothing to try again.",
    );
    expect(viewer.presentation.actions!.onRetry).not.toHaveBeenCalled();
    const stopped = input("closed");
    rerender(<App catalog={catalog} viewer={stopped} />);
    fireEvent.keyDown(document.body, { key: "r" });
    await act(async () => {});
    expect(stopped.presentation.actions!.onRetry).toHaveBeenCalledOnce();
  });

  it("keeps the controls under a resting mouse, but not after a tap", () => {
    vi.useFakeTimers();
    try {
      render(<App catalog={catalog} viewer={input()} />);
      const player = document.querySelector<HTMLElement>("section.player")!;
      const toolbar = player.querySelector(".player-toolbar")!;
      const idle = () => player.hasAttribute("data-idle");
      fireEvent.pointerEnter(toolbar, { pointerType: "mouse" });
      act(() => {
        vi.advanceTimersByTime(6000);
      });
      expect(idle()).toBe(false);
      fireEvent.pointerLeave(toolbar, { pointerType: "mouse" });
      act(() => {
        vi.advanceTimersByTime(3000);
      });
      expect(idle()).toBe(true);
      // Touch leaves :hover on the tapped control; it must not pin them.
      fireEvent.pointerUp(player.querySelector("video")!, {
        pointerType: "touch",
      });
      expect(idle()).toBe(false);
      fireEvent.pointerEnter(toolbar, { pointerType: "touch" });
      act(() => {
        vi.advanceTimersByTime(3000);
      });
      expect(idle()).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("offers the stream choice in the camera sheet", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<App catalog={catalog} viewer={input()} onSelect={onSelect} />);
    await user.click(screen.getByRole("button", { name: "Cameras" }));
    const sheet = document.querySelector<HTMLElement>(".camera-sheet")!;
    await user.selectOptions(within(sheet).getByLabelText("Stream"), "compact");
    await waitFor(() =>
      expect(onSelect).toHaveBeenLastCalledWith({
        camera_id: "room1",
        stream_id: "compact",
      }),
    );
    expect(sheet.hasAttribute("open")).toBe(true);
    expect(document.querySelectorAll("#stream-select")).toHaveLength(1);
  });

  it("returns focus to the viewer when a dialog's opener is gone", async () => {
    const user = userEvent.setup();
    render(<App catalog={catalog} viewer={input()} />);
    await user.click(screen.getByRole("button", { name: "Cameras" }));
    const sheet = document.querySelector<HTMLElement>(".camera-sheet")!;
    // A switch replaced the player and its Cameras button, so closing the
    // dialog leaves focus on the page.
    (document.activeElement as HTMLElement).blur();
    fireEvent(sheet, new Event("close"));
    expect(document.activeElement).toBe(document.querySelector("main"));
  });
});

describe("live status and recovery", () => {
  const T0 = Date.parse("2026-11-15T10:04:05Z");
  afterEach(() => {
    vi.useRealTimers();
  });
  const tick = (ms: number) =>
    act(() => {
      vi.advanceTimersByTime(ms);
    });
  const failed = (error: ErrorBody): ViewerInput => {
    const viewer = input("failed");
    viewer.presentation.error = error;
    return viewer;
  };
  const choose = () =>
    screen.queryByRole("button", { name: "Choose another camera" });

  it("counts down the recovery window over the last frame", () => {
    vi.useFakeTimers({ now: T0 });
    const { rerender } = render(<App catalog={catalog} viewer={input()} />);
    // The announcement goes through a region present before it changes.
    const spoken = document.querySelector(
      "section.player p.sr-only[role='status']",
    )!;
    expect(spoken.textContent).toBe("");
    const viewer = input("reconnecting");
    viewer.presentation.recoverBy = performance.now() + 15000;
    rerender(<App catalog={catalog} viewer={viewer} />);
    expect(spoken.textContent).toBe(
      "Reconnecting. Waiting for video to resume.",
    );
    const notice = document.querySelector(".player-notice")!;
    const seconds = () => notice.querySelector(".countdown")?.textContent;
    expect(notice.getAttribute("role")).toBeNull();
    expect(notice.textContent).toContain("Reconnecting…");
    // The seconds are visual only, so nothing is announced every second.
    expect(seconds()).toBe("15 s");
    expect(
      notice.querySelector(".countdown")!.getAttribute("aria-hidden"),
    ).toBe("true");
    // No full message or scrim covers the frame.
    expect(
      document.querySelector(".video-stage")!.classList.contains("has-message"),
    ).toBe(false);
    expect(screen.queryByRole("heading", { name: /Reconnecting/ })).toBeNull();
    expect(document.querySelector("video")!.getAttribute("aria-busy")).toBe(
      "true",
    );
    tick(4000);
    expect(seconds()).toBe("11 s");
    // Past the deadline the failure is due; no zero or negative count shows.
    tick(11000);
    expect(seconds()).toBeUndefined();
    expect(notice.textContent).toContain("Reconnecting…");
    // A stall with no deadline shows no seconds.
    const stalled = input("reconnecting");
    rerender(<App catalog={catalog} viewer={stalled} />);
    expect(document.querySelector(".countdown")).toBeNull();
    rerender(<App catalog={catalog} viewer={input()} />);
    expect(spoken.textContent).toBe("");
  });

  it("counts down an automatic retry that Stop can end", () => {
    vi.useFakeTimers({ now: T0 });
    const lost = () =>
      failed({ code: "media_connection_failed", message: "", retryable: true });
    const viewer = lost();
    viewer.presentation.retryAt = performance.now() + 3000;
    const { rerender } = render(<App catalog={catalog} viewer={viewer} />);
    expect(screen.getByRole("heading", { name: "Connection lost" })).toBeTruthy();
    const detail = document.querySelector(".player-message h2 + p")!;
    expect(detail.textContent).toBe("Trying again automatically in 3 s.");
    // The seconds are visual only, inside the message's live region. The
    // region present from the start says what happens, once.
    expect(
      detail.querySelector(".countdown")!.getAttribute("aria-hidden"),
    ).toBe("true");
    const spoken = document.querySelector(
      "section.player p.sr-only[role='status']",
    )!;
    expect(spoken.textContent).toBe(
      "Connection lost. Trying again automatically.",
    );
    // Still recovering, not a dead end: pill, tab title, favicon and row agree.
    // Each pill of this page's state counts down to the try, visually only.
    const rail = document.querySelector<HTMLElement>("#camera-rail")!;
    const pill = document.querySelector(".stage-status .pill")!;
    expect(pill.textContent).toBe("Reconnecting · 3 s");
    expect(pill.classList.contains("tone-busy")).toBe(true);
    expect(pill.classList.contains("on-stage")).toBe(true);
    expect(pill.querySelector(".countdown")!.getAttribute("aria-hidden")).toBe("true");
    expect(document.querySelector(".camera-facts .pill")!.textContent).toBe(
      "Reconnecting · 3 s",
    );
    expect(document.title).toBe("Room 1 · Reconnecting · camstream");
    const icon = () =>
      decodeURIComponent(
        document
          .querySelector<HTMLLinkElement>('link[rel~="icon"]')!
          .getAttribute("href")!,
      );
    expect(icon()).toContain("favicon-busy");
    expect(rail.querySelector("[aria-current='page'] .pill")!.textContent).toBe(
      "Reconnecting · 3 s",
    );
    expect(document.querySelector("video")!.getAttribute("aria-busy")).toBe(
      "true",
    );
    tick(2000);
    expect(detail.textContent).toBe("Trying again automatically in 1 s.");
    expect(pill.textContent).toBe("Reconnecting · 1 s");
    tick(1000);
    expect(detail.textContent).toBe("Trying again automatically.");
    expect(pill.textContent).toBe("Reconnecting");
    // Try again starts at once; Stop ends the automatic retry.
    const actions = viewer.presentation.actions!;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(actions.onRetry).toHaveBeenCalledOnce();
    const stop = screen.getByRole("button", { name: "Stop" });
    expect(stop.getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(stop);
    expect(actions.onStop).toHaveBeenCalledOnce();
    // With no retry pending, the same failure waits for Try again.
    rerender(<App catalog={catalog} viewer={lost()} />);
    expect(
      screen.getByText(errorCopy.media_connection_failed.detail),
    ).toBeTruthy();
    expect(spoken.textContent).toBe("");
    const failedPill = document.querySelector(".stage-status .pill")!;
    expect(failedPill.textContent).toBe("Unavailable");
    expect(failedPill.classList.contains("tone-danger")).toBe(true);
    expect(icon()).toContain("favicon-danger");
    expect(
      screen.getByRole("button", { name: "Stop" }).getAttribute("aria-disabled"),
    ).toBe("true");
  });

  it("shows how fresh the status is and warns when updates stop", () => {
    vi.useFakeTimers({ now: T0 });
    const viewer = input();
    viewer.statusAt = performance.now();
    viewer.observingSince = viewer.statusAt - 2000;
    render(<App catalog={catalog} viewer={viewer} />);
    expect(screen.getByText("Updated just now")).toBeTruthy();
    tick(5000);
    expect(screen.getByText("Updated 5 s ago")).toBeTruthy();
    expect(document.querySelector(".stale")).toBeNull();
    tick(5000);
    expect(screen.getByText("No update for 10 s").className).toBe("stale");
    tick(110000);
    expect(screen.getByText("No update for 2 min")).toBeTruthy();
    tick(3 * 3600000);
    expect(screen.getByText("No update for 3 h")).toBeTruthy();
  });

  it("warns only after the page has asked for a whole window", () => {
    vi.useFakeTimers({ now: T0 });
    const viewer = input();
    const shown = performance.now();
    // A hidden page does not ask, so an old update is only old.
    viewer.statusAt = shown - 600000;
    const { rerender } = render(<App catalog={catalog} viewer={viewer} />);
    expect(screen.getByText("Updated 10 min ago")).toBeTruthy();
    expect(document.querySelector(".stale")).toBeNull();
    // Shown again, its first request gets a whole window before a warning.
    rerender(
      <App catalog={catalog} viewer={{ ...viewer, observingSince: shown }} />,
    );
    tick(9000);
    expect(document.querySelector(".stale")).toBeNull();
    tick(1000);
    expect(screen.getByText("No update for 10 min").className).toBe("stale");
    // No answer at all since the page started asking.
    rerender(
      <App
        catalog={catalog}
        viewer={{ ...input(), observingSince: performance.now() - 12000 }}
      />,
    );
    expect(screen.getByText("No update for 12 s").className).toBe("stale");
  });

  it("names the safe code, camera, stream and time of a failure", () => {
    vi.useFakeTimers({ now: T0 });
    const viewer = failed({
      code: "media_connection_failed",
      message: "ice failed at 10.0.0.7",
      retryable: true,
    });
    const { rerender } = render(<App catalog={catalog} viewer={viewer} />);
    const details = document.querySelector(".error-details")!;
    const time = new Date(T0).toLocaleTimeString();
    expect(details.textContent).toBe(
      `media_connection_failed · Room 1 · Default · ${time}`,
    );
    expect(details.querySelector("time")!.getAttribute("datetime")).toBe(
      "2026-11-15T10:04:05.000Z",
    );
    expect(document.body.textContent).not.toContain("10.0.0.7");
    // The time stays that of the first report.
    tick(60000);
    rerender(<App catalog={catalog} viewer={{ ...viewer }} />);
    expect(details.querySelector("time")!.textContent).toBe(time);
    // A different failure is a new report.
    rerender(
      <App
        catalog={catalog}
        viewer={failed({ code: "camera_busy", message: "", retryable: true })}
      />,
    );
    expect(document.querySelector(".error-details")!.textContent).toBe(
      `camera_busy · Room 1 · Default · ${new Date(T0 + 60000).toLocaleTimeString()}`,
    );
    // Without a failure there are no details.
    rerender(<App catalog={catalog} viewer={input("connecting")} />);
    expect(document.querySelector(".error-details")).toBeNull();
  });

  it("names the code and time of a catalog failure", () => {
    vi.useFakeTimers({ now: T0 });
    render(<App catalog={catalog} error={samples.denied.error as ErrorBody} />);
    expect(document.querySelector(".error-details")!.textContent).toBe(
      `access_denied · ${new Date(T0).toLocaleTimeString()}`,
    );
    expect(document.body.textContent).not.toContain("Access denied.");
  });

  it("offers another camera where this camera fails", () => {
    const { rerender } = render(
      <App
        catalog={catalog}
        viewer={failed({ code: "camera_busy", message: "", retryable: true })}
      />,
    );
    // Try again stays the first step while it may still work.
    expect(choose()!.className).toBe("btn stage-secondary");
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    fireEvent.click(choose()!);
    const sheet = document.querySelector<HTMLElement>(".camera-sheet")!;
    expect(sheet.hasAttribute("open")).toBe(true);
    expect(within(sheet).getByRole("link", { name: /Room 2/ })).toBeTruthy();
    fireEvent.click(within(sheet).getByRole("button", { name: "Close" }));
    expect(sheet.hasAttribute("open")).toBe(false);
    // Only failures reported for this camera or stream offer it. Lost
    // connections and timeouts may be this device's network, and the rest
    // affect every camera.
    const scoped = [
      "not_found",
      "authentication_failed",
      "camera_unreachable",
      "source_credentials_unavailable",
      "stream_unavailable",
      "source_unavailable",
      "unsupported_capability",
      "camera_busy",
      "conflict",
    ];
    for (const code of Object.keys(errorCopy) as (keyof typeof errorCopy)[]) {
      rerender(
        <App
          catalog={catalog}
          viewer={failed({ code, message: "", retryable: true })}
        />,
      );
      expect([code, Boolean(choose())]).toEqual([code, scoped.includes(code)]);
    }
    // So do offline and failed views without a reported error.
    for (const state of ["offline", "failed"] as const) {
      rerender(<App catalog={catalog} viewer={input(state)} />);
      expect(choose()).toBeTruthy();
    }
    // Where trying again won't help, it becomes the main step.
    const source = failed({
      code: "source_unavailable",
      message: "",
      retryable: false,
    });
    rerender(<App catalog={catalog} viewer={source} />);
    expect(choose()!.className).toBe("btn stage-primary");
    // With no other camera there is nothing to choose.
    rerender(
      <App catalog={{ cameras: [catalog.cameras[0]!] }} viewer={source} />,
    );
    expect(choose()).toBeNull();
    // A view that needs a reload offers only the reload.
    const lost = failed({ code: "camera_busy", message: "", retryable: true });
    lost.presentation.reloadRequired = true;
    rerender(<App catalog={catalog} viewer={lost} />);
    expect(choose()).toBeNull();
    // Waiting, playing and paused views are not dead ends.
    rerender(<App catalog={catalog} viewer={input("connecting")} />);
    expect(choose()).toBeNull();
  });

  it("shows real status or none in the camera list", () => {
    const unknown: CameraList = {
      cameras: catalog.cameras.map((item) => ({
        ...item,
        availability: "unknown" as const,
      })),
    };
    const { rerender } = render(
      <App catalog={unknown} viewer={input("connecting")} />,
    );
    const rail = document.querySelector<HTMLElement>("#camera-rail")!;
    const badge = (name: string) =>
      within(rail)
        .getByRole("link", { name: new RegExp(name) })
        .querySelector(".pill")?.textContent;
    expect(within(rail).queryByText("Status unknown")).toBeNull();
    // The selected row shows this page's own player state.
    expect(badge("Room 1")).toBe("Connecting");
    expect(badge("Room 2")).toBeUndefined();
    rerender(<App catalog={unknown} viewer={input("playing")} />);
    expect(badge("Room 1")).toBe("Live");
    // Availability the catalog does report still shows.
    rerender(<App catalog={catalog} viewer={input("playing")} />);
    expect(badge("Room 2")).toBe("Live");
    // Before the player reports, the selected row shows nothing.
    rerender(<App catalog={unknown} />);
    expect(badge("Room 1")).toBeUndefined();
    expect(within(rail).queryByText("Status unknown")).toBeNull();
  });

  it("shows another camera's status only when it says something, and dims a failed one", () => {
    const rows = (room1: State, room2: State): CameraList => ({
      cameras: [
        { ...catalog.cameras[0]!, availability: room1 },
        { ...catalog.cameras[1]!, availability: room2 },
      ],
    });
    const { rerender } = render(
      <App catalog={rows("idle", "idle")} viewer={input("playing")} />,
    );
    const rail = document.querySelector<HTMLElement>("#camera-rail")!;
    const row = (name: string) =>
      within(rail).getByRole("link", { name: new RegExp(name) });
    const badge = (name: string) =>
      row(name).querySelector(".pill")?.textContent;
    const dimmed = (name: string) => row(name).classList.contains("dim");
    // Idle does not establish that a camera can play.
    for (const state of ["idle", "unknown", "closing", "closed"] as const) {
      rerender(<App catalog={rows("idle", state)} viewer={input("playing")} />);
      expect(badge("Room 2")).toBeUndefined();
      expect(dimmed("Room 2")).toBe(false);
    }
    for (const [state, label, dim] of [
      ["connecting", "Connecting", false],
      ["reconnecting", "Reconnecting", false],
      ["playing", "Live", false],
      ["failed", "Unavailable", true],
      ["offline", "Offline", true],
    ] as const) {
      rerender(<App catalog={rows("idle", state)} viewer={input("playing")} />);
      expect(badge("Room 2")).toBe(label);
      expect(dimmed("Room 2")).toBe(dim);
    }
    // A failed camera stays a link to its view.
    expect(row("Room 2").getAttribute("href")).toContain("camera=room2");
    // The selected row shows this page's own state and is never dimmed, even
    // when that state is a failure.
    rerender(<App catalog={rows("failed", "idle")} viewer={input("playing")} />);
    expect(badge("Room 1")).toBe("Live");
    expect(dimmed("Room 1")).toBe(false);
    const unreachable = failed({
      code: "camera_unreachable",
      message: "",
      retryable: false,
    });
    rerender(<App catalog={rows("failed", "idle")} viewer={unreachable} />);
    expect(badge("Room 1")).toBe("Unavailable");
    expect(dimmed("Room 1")).toBe(false);
  });
});

describe("camera list upkeep", () => {
  it("keeps the rail's open or collapsed choice on this device", async () => {
    const user = userEvent.setup();
    const { unmount } = render(<App catalog={catalog} />);
    const toggle = () => screen.getByRole("button", { name: "Camera list" });
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    await user.click(toggle());
    unmount();
    render(<App catalog={catalog} />);
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    await user.click(toggle());
    expect(localStorage.getItem("camstream.rail")).toBe("open");
  });

  it("holds only the cameras, leaving Add camera to the app's rail", async () => {
    const user = userEvent.setup();
    const add = vi.fn();
    render(<App catalog={catalog} onAddCamera={add} />);
    const panel = screen.getByRole("navigation", { name: "Cameras" });
    expect(within(panel).getAllByRole("button").map((button) => button.getAttribute("aria-label"))).toEqual([
      "Camera list",
      "Room 1 actions",
      "Room 2 actions",
    ]);
    expect(panel.lastElementChild!.classList.contains("camera-list")).toBe(true);
    await user.click(
      within(screen.getByRole("navigation", { name: "Main" })).getByRole("button", { name: "Add camera" }),
    );
    expect(add).toHaveBeenCalledOnce();
  });

  it("marks a stale list at the top of the rail and refreshes it on request", async () => {
    const user = userEvent.setup();
    let settle!: () => void;
    const refresh = vi.fn(() => new Promise<void>((resolve) => (settle = resolve)));
    const { rerender } = render(
      <App catalog={catalog} catalogStale refreshCatalog={refresh} />,
    );
    const rail = screen.getByRole("navigation", { name: "Cameras" });
    const notice = within(rail).getByText("Camera list may be out of date.");
    expect(
      notice.compareDocumentPosition(within(rail).getByRole("list")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await user.click(within(rail).getByRole("button", { name: "Refresh" }));
    expect(refresh).toHaveBeenCalledOnce();
    const busy = within(rail).getByRole("button", { name: "Refreshing…" });
    expect((busy as HTMLButtonElement).disabled).toBe(true);
    settle();
    await waitFor(() =>
      expect(within(rail).getByRole("button", { name: "Refresh" })).toBeTruthy(),
    );
    rerender(<App catalog={catalog} refreshCatalog={refresh} />);
    expect(screen.queryByText("Camera list may be out of date.")).toBeNull();
    // With no camera to list, the notice joins the empty state.
    rerender(<App catalog={{ cameras: [] }} catalogStale refreshCatalog={refresh} />);
    expect(
      screen
        .getByText("Camera list may be out of date.")
        .closest(".catalog-message")
        ?.querySelector("h2")?.textContent,
    ).toBe("No cameras yet");
  });

  it("tells the player's tools when the list is stale, so talk can wait", () => {
    const tools = vi.fn((..._args: unknown[]) => <p>Player tools</p>);
    const { rerender } = render(<App catalog={catalog} playerTools={tools} />);
    expect(screen.getByRole("main").textContent).toContain("Player tools");
    expect(tools.mock.lastCall?.[4]).toBe(false);
    rerender(<App catalog={catalog} playerTools={tools} catalogStale />);
    expect(tools.mock.lastCall?.[4]).toBe(true);
  });
});

describe("camera actions", () => {
  const [room1, room2] = catalog.cameras;
  // Room 1's sign-in can change; Room 2's source needs a reset.
  const managed: CameraList = {
    cameras: [
      { ...room1!, can_update_credentials: true },
      {
        ...room2!,
        streams: room2!.streams.map((item) => ({
          ...item,
          can_reconnect: true,
          recovery_required: true,
        })),
      },
    ],
  };
  const more = (name: string) =>
    screen.getByRole("button", { name: `${name} actions` });
  const items = () =>
    screen.getAllByRole("menuitem").map((item) => item.textContent);
  const focused = () => document.activeElement?.textContent;

  it("shows every camera's placeholder alike, with its number key, and hints the first nine keys", () => {
    const cameras = Array.from({ length: 10 }, (_, i) => ({
      id: `camera${i}`,
      name: `Camera ${i}`,
      availability: "idle" as const,
      streams: [
        {
          id: "default",
          name: "Default",
          capabilities: { video: true, audio: false },
        },
      ],
    }));
    const { rerender } = render(<App catalog={{ cameras }} />);
    const links = () => screen.getAllByRole("link", { name: /^Camera \d/ });
    const thumbs = () => links().map((link) => link.querySelector(".camera-thumb")!);
    // No camera takes a look from its place in the list: each placeholder shows
    // its number key, and the tenth, which has none, the camera icon.
    expect(thumbs().map((thumb) => thumb.className)).toEqual(Array(10).fill("camera-thumb"));
    expect(thumbs().map((thumb) => thumb.querySelector(".thumb-key")?.textContent ?? null)).toEqual(
      ["1", "2", "3", "4", "5", "6", "7", "8", "9", null],
    );
    expect(thumbs()[9]!.querySelector("svg")).toBeTruthy();
    expect(links().map((link) => link.getAttribute("aria-keyshortcuts"))).toEqual(
      ["1", "2", "3", "4", "5", "6", "7", "8", "9", null],
    );
    // The hints are drawn, not read: the link already names its shortcut.
    expect(links()[0]!.querySelector(".camera-key")!.getAttribute("aria-hidden")).toBe(
      "true",
    );
    expect(links()[0]!.querySelector(".thumb-key")!.getAttribute("aria-hidden")).toBe("true");
    expect(links()[9]!.querySelector(".camera-key")).toBeNull();
    // Removing a camera moves the keys after it, as the shortcuts move, and
    // changes nothing else about the others.
    rerender(<App catalog={{ cameras: cameras.slice(1) }} />);
    expect(thumbs().map((thumb) => thumb.className)).toEqual(Array(9).fill("camera-thumb"));
    expect(thumbs().map((thumb) => thumb.querySelector(".thumb-key")?.textContent)).toEqual(
      ["1", "2", "3", "4", "5", "6", "7", "8", "9"],
    );
  });

  it("offers each camera's actions in a menu the keyboard drives", async () => {
    const user = userEvent.setup();
    const settings = vi.fn();
    const reconnect = vi.fn();
    const { rerender } = render(
      <App catalog={managed} cameraSettings={camera => () => settings(camera.id)} onReconnect={reconnect} />,
    );
    await user.click(more("Room 1"));
    expect(more("Room 1").getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("menu", { name: "Room 1 actions" })).toBeTruthy();
    expect(items()).toEqual(["Settings", "Copy link"]);
    expect(focused()).toBe("Settings");
    // The arrows wrap; Home and End go to either end.
    await user.keyboard("{ArrowDown}");
    expect(focused()).toBe("Copy link");
    await user.keyboard("{ArrowDown}");
    expect(focused()).toBe("Settings");
    await user.keyboard("{ArrowUp}");
    expect(focused()).toBe("Copy link");
    await user.keyboard("{Home}");
    expect(focused()).toBe("Settings");
    await user.keyboard("{End}");
    expect(focused()).toBe("Copy link");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(more("Room 1"));
    expect(more("Room 1").getAttribute("aria-expanded")).toBe("false");
    // Its button closes it again.
    await user.click(more("Room 1"));
    await user.click(more("Room 1"));
    expect(screen.queryByRole("menu")).toBeNull();
    // A choice closes the menu, then runs.
    await user.click(more("Room 1"));
    await user.click(screen.getByRole("menuitem", { name: "Settings" }));
    expect(settings).toHaveBeenCalledWith("room1");
    expect(screen.queryByRole("menu")).toBeNull();
    // A manager opens any camera's Settings; a server camera's are read-only.
    await user.click(more("Room 2"));
    expect(items()).toEqual(["Settings", "Reconnect", "Copy link"]);
    await user.click(screen.getByRole("menuitem", { name: "Reconnect" }));
    expect(reconnect).toHaveBeenCalledWith({
      camera_id: "room2",
      stream_id: "default",
    });
    // Tab and a press elsewhere close it too.
    await user.click(more("Room 2"));
    await user.tab();
    expect(screen.queryByRole("menu")).toBeNull();
    await user.click(more("Room 2"));
    await user.click(document.body);
    expect(screen.queryByRole("menu")).toBeNull();
    // Someone who cannot manage cameras can still copy a link.
    rerender(<App catalog={managed} />);
    await user.click(more("Room 1"));
    expect(items()).toEqual(["Copy link"]);
  });

  it("copies a camera's link and says whether it worked", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    try {
      render(<App catalog={catalog} />);
      const toast = () => document.querySelector(".toast")!;
      const copy = async (name: string) => {
        fireEvent.click(more(name));
        fireEvent.click(screen.getByRole("menuitem", { name: "Copy link" }));
        await act(async () => {
          for (let i = 0; i < 5; i++) await Promise.resolve();
        });
      };
      expect(toast().getAttribute("role")).toBe("status");
      expect(toast().textContent).toBe("");
      await copy("Room 2");
      expect(writeText).toHaveBeenCalledWith(
        new URL("/live?camera=room2", location.href).href,
      );
      expect(toast().textContent).toBe("Copied the link to Room 2.");
      act(() => {
        vi.advanceTimersByTime(4000);
      });
      expect(toast().textContent).toBe("");
      writeText.mockRejectedValueOnce(new Error("denied"));
      await copy("Room 1");
      expect(toast().textContent).toBe(
        "Couldn’t copy the link. Open the camera and copy the page address.",
      );
    } finally {
      vi.useRealTimers();
      Reflect.deleteProperty(navigator, "clipboard");
    }
  });

  it("still names the camera that left when the list reloads in between", () => {
    const props = { initialSelection: { camera_id: "room2", stream_id: "default" } };
    const { rerender } = render(<App catalog={catalog} {...props} />);
    const toast = () => document.querySelector(".toast")!.textContent;
    // Playback refused for a removed camera reloads the list before a poll
    // would have shown it gone.
    rerender(<App catalog={{ cameras: [] }} loading {...props} />);
    expect(toast()).toBe("");
    rerender(<App catalog={{ cameras: [room1!] }} {...props} />);
    expect(toast()).toBe("Room 2 was removed from the camera list.");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toContain("Room 1");
  });
  it("says so when the camera on screen leaves the list, and moves to the next", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const onSelect = vi.fn();
      const props = { initialSelection: { camera_id: "room2", stream_id: "default" }, onSelect };
      const { rerender } = render(<App catalog={catalog} {...props} />);
      const toast = () => document.querySelector(".toast")!.textContent;
      // Another camera leaving, or the list failing, says nothing.
      rerender(<App catalog={{ cameras: [room2!] }} {...props} />);
      expect(toast()).toBe("");
      rerender(<App catalog={{ cameras: [room2!] }} error={samples.denied.error as ErrorBody} {...props} />);
      expect(toast()).toBe("");
      rerender(<App catalog={catalog} {...props} />);
      rerender(<App catalog={{ cameras: [room1!] }} {...props} />);
      expect(toast()).toBe("Room 2 was removed from the camera list.");
      expect(onSelect).toHaveBeenLastCalledWith({ camera_id: "room1", stream_id: "default" });
      act(() => {
        vi.advanceTimersByTime(4000);
      });
      expect(toast()).toBe("");
    } finally {
      vi.useRealTimers();
    }
  });

  it("ends the strip with Reconnect, then the camera's page and Single and Wall", async () => {
    const user = userEvent.setup();
    const reconnect = vi.fn();
    // Only Room 1's default stream needs a reset.
    const failing = {
      ...managed.cameras[0]!,
      streams: managed.cameras[0]!.streams.map((item) => ({
        ...item,
        can_reconnect: true,
        recovery_required: item.id === "default",
      })),
    };
    const props = {
      onAddCamera: vi.fn(),
      cameraSettings: (camera: CameraSummary) => () => void camera,
      onReconnect: reconnect,
    };
    const { rerender } = render(
      <App catalog={{ cameras: [failing, room2!] }} {...props} />,
    );
    const strip = () => within(screen.getByRole("banner"));
    const actions = () =>
      [...screen.getByRole("banner").querySelector(".info-actions")!.children].map(
        (item) => item.textContent,
      );
    expect(actions()).toEqual(["Reconnect", "Camera settings", "SingleWall"]);
    await user.click(strip().getByRole("button", { name: "Reconnect" }));
    expect(reconnect).toHaveBeenCalledWith({
      camera_id: "room1",
      stream_id: "default",
    });
    // The camera's page takes the place of the drawer's Settings.
    expect(strip().getByRole("link", { name: "Camera settings" }).getAttribute("href")).toBe(
      "/cameras/room1",
    );
    // The shown stream decides; a reset not yet confirmed keeps it on offer.
    await user.selectOptions(strip().getByLabelText("Stream"), "compact");
    expect(actions()).toEqual(["Camera settings", "SingleWall"]);
    rerender(
      <App
        catalog={{ cameras: [failing, room2!] }}
        {...props}
        recoveryPending={{ camera_id: "room1", stream_id: "compact" }}
      />,
    );
    expect(actions()).toEqual(["Reconnect", "Camera settings", "SingleWall"]);
    rerender(<App catalog={{ cameras: [failing, room2!] }} />);
    expect(actions()).toEqual(["Camera details", "SingleWall"]);
  });
});

describe("the wall", () => {
  const room3 = {
    ...catalog.cameras[1]!,
    id: "room3",
    name: "Room 3",
    availability: "failed" as const,
  };
  const three: CameraList = { cameras: [...catalog.cameras, room3] };
  const room1 = { camera_id: "room1", stream_id: "default" };
  const room2 = { camera_id: "room2", stream_id: "default" };
  const tiles = () => screen.getByRole("list", { name: "All cameras" });
  const tile = (name: string) =>
    within(tiles()).getByRole("link", { name: new RegExp(`^${name}`) });
  const row = (name: string) =>
    within(document.querySelector<HTMLElement>("#camera-rail")!).getByRole("link", {
      name: new RegExp(name),
    });
  const views = () => screen.queryByRole("navigation", { name: "View" });
  const view = (name: string) => within(views()!).getByRole("link", { name });
  const current = (name: string) => view(name).getAttribute("aria-current");

  it("offers the wall with two or more cameras, and plays nothing there", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<App catalog={catalog} viewer={input()} onSelect={onSelect} />);
    // The switch ends the strip on both views, so it stays put.
    const last = () =>
      screen.getByRole("banner").querySelector(".info-actions")!.lastElementChild;
    expect([current("Single"), current("Wall")]).toEqual(["page", null]);
    expect(last()).toBe(views());
    expect(view("Wall").getAttribute("href")).toBe("/live/wall");
    expect(onSelect).toHaveBeenLastCalledWith(room1);
    expect(row("Room 1").querySelector(".pill")?.textContent).toBe("Live");
    await user.click(view("Wall"));
    expect(location.pathname).toBe("/live/wall");
    expect([current("Single"), current("Wall")]).toEqual([null, "page"]);
    expect(last()).toBe(views());
    // Single returns to the camera that played.
    expect(view("Single").getAttribute("href")).toBe("/live?camera=room1");
    // The page gives up its viewer slot; the player, its details and the
    // camera list go.
    expect(onSelect).toHaveBeenLastCalledWith(undefined);
    expect(document.querySelector("video")).toBeNull();
    expect(document.querySelector(".camera-facts")).toBeNull();
    expect(document.querySelector("#camera-rail")).toBeNull();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("All cameras");
    expect(document.title).toBe("All cameras · camstream");
    // Tiles name each camera and its status as the list does: the server's.
    expect(
      within(tiles()).getAllByRole("link").map((link) => link.querySelector(".camera-label")!.textContent),
    ).toEqual(["Room 1", "Room 2Live"]);
    // A tile's number key is drawn, not read, as in the list.
    expect(within(tiles()).getByRole("link", { name: "Room 1" }).querySelector("kbd")!.getAttribute("aria-hidden")).toBe("true");
    expect(tile("Room 1").getAttribute("aria-current")).toBe("page");
    expect(tile("Room 1").getAttribute("href")).toBe("/live?camera=room1");
    expect(tile("Room 2").getAttribute("aria-current")).toBeNull();
    expect(tile("Room 2").getAttribute("aria-keyshortcuts")).toBe("2");
  });

  it("shows each camera's last frame on its tile and list row, or the placeholder with its key", () => {
    const previewFor = (id: string): PreviewSource =>
      id === "room2"
        ? { kind: "frame", url: "data:image/jpeg;base64,cm9vbTI=", at: performance.now() }
        : { kind: "none" };
    const wall = render(<App catalog={three} previewFor={previewFor} route="/live/wall" />);
    expect(tile("Room 2").querySelector("img")?.getAttribute("src")).toBe("data:image/jpeg;base64,cm9vbTI=");
    expect(tile("Room 2").textContent).toBe("Room 2LiveSeen just now");
    expect(tile("Room 2").querySelector("kbd")).toBeNull();
    expect(tile("Room 1").querySelector(".camera-thumb svg")).toBeTruthy();
    expect(tile("Room 1").querySelector(".camera-thumb kbd")!.textContent).toBe("1");
    expect(tile("Room 1").querySelector("img")).toBeNull();
    // A failed camera is dimmed, as in the list, and shows the same placeholder.
    expect(tile("Room 3").classList.contains("dim")).toBe(true);
    expect(tile("Room 3").querySelector(".camera-thumb kbd")!.textContent).toBe("3");
    wall.unmount();
    // Live's camera list shows the same frame in its row's square, without its age.
    render(<App catalog={three} previewFor={previewFor} />);
    expect(row("Room 2").querySelector(".camera-thumb img")?.getAttribute("src")).toBe(
      "data:image/jpeg;base64,cm9vbTI=",
    );
    expect(row("Room 2").textContent).not.toContain("Seen");
    expect(row("Room 1").querySelector(".thumb-key")!.textContent).toBe("1");
  });

  it("opens a chosen tile on Live, and Back returns to the wall", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<App catalog={catalog} viewer={input()} onSelect={onSelect} />);
    await user.click(view("Wall"));
    await user.click(tile("Room 2"));
    expect(onSelect).toHaveBeenLastCalledWith(room2);
    expect(location.pathname + location.search).toBe("/live?camera=room2");
    expect(current("Single")).toBe("page");
    expect(screen.queryByRole("list", { name: "All cameras" })).toBeNull();
    // A new screen starts with its heading focused.
    const heading = screen.getByRole("heading", { level: 1 });
    expect(heading.textContent).toBe("Room 2");
    expect(document.activeElement).toBe(heading);
    expect(document.querySelectorAll("video")).toHaveLength(1);
    history.back();
    await waitFor(() => expect(location.pathname).toBe("/live/wall"));
    // Leaving Live ends the session once its effects clean up.
    await waitFor(() => expect(onSelect).toHaveBeenLastCalledWith(undefined));
    // The camera that played last is the wall's current tile, and opens again.
    expect(tile("Room 2").getAttribute("aria-current")).toBe("page");
    history.forward();
    await waitFor(() => expect(onSelect).toHaveBeenLastCalledWith(room2));
    expect(document.querySelectorAll("video")).toHaveLength(1);
  });

  it("switches with G, and number keys and [ ] open a camera from the wall", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<App catalog={three} viewer={input()} onSelect={onSelect} />);
    await user.keyboard("g");
    expect(location.pathname).toBe("/live/wall");
    expect(onSelect).toHaveBeenLastCalledWith(undefined);
    await user.keyboard("g");
    expect(location.pathname + location.search).toBe("/live?camera=room1");
    expect(onSelect).toHaveBeenLastCalledWith(room1);
    await user.keyboard("g");
    await user.keyboard("2");
    expect(screen.queryByRole("list", { name: "All cameras" })).toBeNull();
    expect(onSelect).toHaveBeenLastCalledWith(room2);
    // [ and ] step from the camera that played last.
    await user.keyboard("g");
    await user.keyboard("]");
    expect(location.pathname).toBe("/live");
    expect(onSelect).toHaveBeenLastCalledWith({ camera_id: "room3", stream_id: "default" });
    // The help lists the key.
    await user.keyboard("?");
    const help = await screen.findByRole("dialog", { name: "Keyboard shortcuts" });
    expect(within(help).getByText("Switch between Single and Wall").nextElementSibling?.textContent).toBe("G");
  });

  it("offers the switch with two or more cameras, and keeps the wall at its address", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    const one: CameraList = { cameras: [catalog.cameras[0]!] };
    const page = render(<App catalog={one} viewer={input()} onSelect={onSelect} />);
    expect(views()).toBeNull();
    await user.keyboard("g");
    expect(location.pathname).toBe("/live");
    page.rerender(<App catalog={three} viewer={input()} onSelect={onSelect} />);
    await user.click(view("Wall"));
    // A reload in between keeps the wall, which still plays nothing.
    page.rerender(<App catalog={{ cameras: [] }} loading viewer={input()} onSelect={onSelect} />);
    expect(screen.getByRole("status").textContent).toBe("Loading cameras…");
    page.rerender(<App catalog={three} viewer={input()} onSelect={onSelect} />);
    expect(within(tiles()).getAllByRole("link")).toHaveLength(3);
    expect(onSelect).toHaveBeenLastCalledWith(undefined);
    // A camera that leaves the list takes its tile with it.
    page.rerender(<App catalog={catalog} viewer={input()} onSelect={onSelect} />);
    expect(within(tiles()).getAllByRole("link")).toHaveLength(2);
    expect(within(tiles()).queryByText("Room 3")).toBeNull();
    // With one camera left the wall shows its tile without the switch; G
    // still returns to Live.
    page.rerender(<App catalog={one} viewer={input()} onSelect={onSelect} />);
    expect(within(tiles()).getAllByRole("link")).toHaveLength(1);
    expect(views()).toBeNull();
    await user.keyboard("g");
    expect(location.pathname).toBe("/live");
    expect(onSelect).toHaveBeenLastCalledWith(room1);
  });

  it("opens a camera asked for elsewhere on Live", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    const page = render(<App catalog={catalog} onSelect={onSelect} />);
    await user.click(view("Wall"));
    page.rerender(<App catalog={catalog} onSelect={onSelect} watchSelection={room2} />);
    expect(screen.queryByRole("list", { name: "All cameras" })).toBeNull();
    expect(onSelect).toHaveBeenLastCalledWith(room2);
    expect(location.pathname + location.search).toBe("/live?camera=room2");
  });
});
