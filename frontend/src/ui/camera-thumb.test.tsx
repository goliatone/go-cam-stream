import { act, cleanup, render, screen } from "@testing-library/preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PreviewSource } from "../components/tile-preview";
import { CameraThumb } from "./camera-thumb";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const thumb = (container: Element) => container.querySelector(".camera-thumb")!;

describe("camera thumbnail", () => {
  it("shows the placeholder with the camera's number key, the same for every camera", () => {
    const { container } = render(
      <>
        <CameraThumb source={{ kind: "none" }} shortcut={3} />
        <CameraThumb source={{ kind: "none" }} shortcut={3} size="row" />
        <CameraThumb source={{ kind: "none" }} />
        <CameraThumb source={{ kind: "none" }} size="row" />
      </>,
    );
    const [tile, row, tileWithoutKey, rowWithoutKey] = [...container.querySelectorAll(".camera-thumb")];
    // No colour or class tells one camera from another.
    for (const each of [tile, row, tileWithoutKey, rowWithoutKey]) expect(each!.className).toBe("camera-thumb");
    expect(tile!.getAttribute("data-size")).toBe("tile");
    expect(row!.getAttribute("data-size")).toBe("row");
    // A tile shows the camera icon over a key cap, a row's square the key alone.
    expect(tile!.querySelector("svg")).toBeTruthy();
    expect(tile!.querySelector("kbd")!.textContent).toBe("3");
    expect(row!.querySelector("svg")).toBeNull();
    expect(row!.querySelector(".thumb-key")!.textContent).toBe("3");
    // A camera without a number key shows the icon.
    expect(tileWithoutKey!.querySelector("svg")).toBeTruthy();
    expect(tileWithoutKey!.textContent).toBe("");
    expect(rowWithoutKey!.querySelector("svg")).toBeTruthy();
    expect(rowWithoutKey!.textContent).toBe("");
    expect(container.querySelector("img")).toBeNull();
  });

  it("shows the last frame and how long ago it was seen, as time passes", () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const now = vi.spyOn(performance, "now").mockReturnValue(10_000);
    const { container } = render(
      <CameraThumb source={{ kind: "frame", url: "data:image/jpeg;base64,frame", at: 10_000 }} shortcut={1} />,
    );
    const image = container.querySelector("img")!;
    expect(image.getAttribute("src")).toBe("data:image/jpeg;base64,frame");
    // The frame says nothing the tile's name and status do not.
    expect(image.getAttribute("alt")).toBe("");
    // The frame shows the camera, so the placeholder and its key give way.
    expect(container.querySelector("svg")).toBeNull();
    expect(container.querySelector("kbd")).toBeNull();
    expect(container.textContent).toBe("Seen just now");
    now.mockReturnValue(15_000);
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(container.textContent).toBe("Seen 5 s ago");
    now.mockReturnValue(10_000 + 125_000);
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(container.textContent).toBe("Seen 2 min ago");
  });

  it("shows a row's frame without its age", () => {
    const { container } = render(
      <CameraThumb source={{ kind: "frame", url: "data:image/jpeg;base64,frame", at: 0 }} shortcut={2} size="row" />,
    );
    expect(thumb(container).querySelector("img")!.getAttribute("src")).toBe("data:image/jpeg;base64,frame");
    expect(thumb(container).textContent).toBe("");
    expect(thumb(container).querySelector(".thumb-key")).toBeNull();
  });

  it("shows the placeholder for a kind it does not know", () => {
    // A newer producer may describe live video or a server snapshot.
    const live = { kind: "live", url: "https://camera.invalid/live" } as unknown as PreviewSource;
    const { container } = render(<CameraThumb source={live} shortcut={6} />);
    expect(thumb(container).querySelector("svg")).toBeTruthy();
    expect(thumb(container).querySelector("kbd")!.textContent).toBe("6");
    expect(thumb(container).querySelector("img")).toBeNull();
  });

  it("draws its children over the picture and adds nothing to a link's name", () => {
    render(
      <a href="#room1" aria-keyshortcuts="1">
        Room 1
        <CameraThumb source={{ kind: "none" }} shortcut={1} size="row">
          <span class="thumb-mark tone-live" />
        </CameraThumb>
      </a>,
    );
    const link = screen.getByRole("link", { name: "Room 1" });
    expect(link.querySelector(".camera-thumb > .thumb-mark")).toBeTruthy();
    expect(link.querySelector(".thumb-key")!.getAttribute("aria-hidden")).toBe("true");
    expect(link.querySelector("svg")).toBeNull();
  });
});
