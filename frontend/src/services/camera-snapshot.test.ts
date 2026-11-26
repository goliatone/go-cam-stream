import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { downloadCameraSnapshot } from "./camera-snapshot";

class TestStream {
  getVideoTracks() { return [{ readyState: "live", muted: false }]; }
}

const drawImage = vi.fn();
const createURL = vi.fn(() => "blob:snapshot");
const revokeURL = vi.fn();
const click = vi.fn();
let encode: BlobCallback;
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("MediaStream", TestStream);
  vi.stubGlobal("URL", { createObjectURL: createURL, revokeObjectURL: revokeURL });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({drawImage} as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(handler => { encode = handler; });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(click);
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function activeVideo(readyState = 4) {
  const video = document.createElement("video");
  Object.defineProperties(video, {
    videoWidth: {value: 1280}, videoHeight: {value: 720}, readyState: {value: readyState},
    paused: {value: false}, srcObject: {value: new TestStream(), writable: true},
  });
  return video;
}

it("downloads the full current frame and releases the object URL", async () => {
  const video = activeVideo();
  const result = downloadCameraSnapshot(() => video);
  expect(drawImage).toHaveBeenCalledWith(video, 0, 0, 1280, 720);
  encode(new Blob(["jpeg"], {type:"image/jpeg"}));
  expect(await result).toBe(true);
  expect(click).toHaveBeenCalledOnce();
  expect(document.querySelector("a[download]")).toBeNull();
  await vi.advanceTimersByTimeAsync(1000);
  expect(revokeURL).toHaveBeenCalledWith("blob:snapshot");
});

it("keeps incomplete or replaced frames out of downloads", async () => {
  expect(await downloadCameraSnapshot(() => activeVideo(1))).toBe(false);
  const video = activeVideo();
  const pending = downloadCameraSnapshot(() => video);
  video.srcObject = new TestStream() as unknown as MediaStream;
  encode(new Blob(["old frame"]));
  expect(await pending).toBe(false);
  expect(createURL).not.toHaveBeenCalled();
  expect(click).not.toHaveBeenCalled();
});
