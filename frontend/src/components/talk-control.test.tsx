// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/preact";
import { afterEach, expect, it, vi } from "vitest";
import TalkControl from "./talk-control";

const talk = vi.hoisted(() => ({ begin: vi.fn(() => true), release: vi.fn() }));
vi.mock("../services/talk-session", () => ({
  TalkSessionController: class {
    begin = talk.begin;
    release = talk.release;
  },
}));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

function control(live = true) {
  return <TalkControl camera="c260" epoch="epoch" live={live} />;
}
const button = () => screen.getByRole("button", { name: "Hold to talk" });
function pointer(target: Element | Window, type: string, pointerId: number) {
  const event = new Event(type, { bubbles: true });
  Object.assign(event, { pointerType: "touch", pointerId, button: 0, isPrimary: true });
  fireEvent(target, event);
}

it("starts only on the first keyboard press and releases on the matching key", () => {
  render(control());
  fireEvent.keyDown(button(), { key: " " });
  fireEvent.keyDown(button(), { key: " ", repeat: true });
  fireEvent.keyUp(window, { key: "Enter" });
  expect(talk.begin).toHaveBeenCalledOnce();
  expect(talk.release).not.toHaveBeenCalled();
  fireEvent.keyUp(window, { key: " " });
  expect(talk.release).toHaveBeenCalledOnce();
});

it("releases when the initiating touch ends or is canceled outside the control", () => {
  render(control());
  pointer(button(), "pointerdown", 1);
  pointer(window, "pointerup", 2);
  expect(talk.release).not.toHaveBeenCalled();
  pointer(window, "pointercancel", 1);
  expect(talk.release).toHaveBeenCalledOnce();
  pointer(button(), "pointerdown", 2);
  pointer(window, "pointerup", 2);
  expect(talk.begin).toHaveBeenCalledTimes(2);
  expect(talk.release).toHaveBeenCalledTimes(2);
});

it.each(["blur", "pagehide", "offline"])("releases on window %s", event => {
  render(control());
  fireEvent.keyDown(button(), { key: "Enter" });
  fireEvent(window, new Event(event));
  expect(talk.release).toHaveBeenCalledOnce();
});

it("releases when playback is lost and again when leaving the camera", () => {
  const view = render(control());
  fireEvent.keyDown(button(), { key: "Enter" });
  view.rerender(control(false));
  expect(talk.release).toHaveBeenCalledOnce();
  expect((button() as HTMLButtonElement).disabled).toBe(true);
  view.unmount();
  expect(talk.release).toHaveBeenCalledTimes(2);
});
