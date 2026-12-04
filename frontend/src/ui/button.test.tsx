import { cleanup, fireEvent, render, screen } from "@testing-library/preact";
import userEvent from "@testing-library/user-event";
import { createRef } from "preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Button, buttonClass } from "./button";

afterEach(cleanup);

const Mark = () => <svg aria-hidden="true" />;

describe("button", () => {
  it("draws each kind on the page and on the video, and an icon alone as a square", () => {
    render(
      <>
        <Button kind="primary">Save</Button>
        <Button>Cancel</Button>
        <Button kind="danger">Remove</Button>
        <Button kind="ghost" surface="stage">
          Viewpoints
        </Button>
        <Button kind="ghost" icon={Mark} aria-label="Close" />
        <Button icon={Mark}>Play</Button>
        <Button kind="ghost" class="camera-more" icon={Mark} aria-label="More" />
      </>,
    );
    const look = (name: string) => screen.getByRole("button", { name }).className;
    expect(look("Save")).toBe("btn btn-primary");
    // Secondary is the default kind.
    expect(look("Cancel")).toBe("btn btn-secondary");
    expect(look("Remove")).toBe("btn btn-danger");
    expect(look("Viewpoints")).toBe("btn stage-ghost");
    expect(look("Close")).toBe("btn btn-ghost btn-icon");
    // An icon beside words keeps the button's padding.
    expect(look("Play")).toBe("btn btn-secondary");
    expect(screen.getByRole("button", { name: "Play" }).firstElementChild?.tagName).toBe("svg");
    expect(look("More")).toBe("btn btn-ghost btn-icon camera-more");
    // A link that acts as a button takes the same classes.
    expect(buttonClass("primary", true)).toBe("btn stage-primary");
    expect(buttonClass("ghost", true, true)).toBe("btn stage-ghost btn-icon");
    expect(buttonClass()).toBe("btn btn-secondary");
    // The video has no danger button, so a stage button's props refuse one.
    // @ts-expect-error A danger kind on the stage would carry no styles.
    void (<Button kind="danger" surface="stage" />);
  });

  it("stays a native button that submits a form only when asked", () => {
    const submit = vi.fn((event: Event) => event.preventDefault());
    render(
      <form onSubmit={submit}>
        <Button>Test connection</Button>
        <Button kind="primary" type="submit">
          Save
        </Button>
      </form>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
    expect(submit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it("passes its state, attributes, handlers and ref to the button", async () => {
    const user = userEvent.setup();
    const click = vi.fn();
    const ref = createRef<HTMLButtonElement>();
    const { rerender } = render(
      <Button ref={ref} kind="ghost" surface="stage" aria-expanded={false} onClick={click}>
        Viewpoints
      </Button>,
    );
    const button = screen.getByRole("button", { name: "Viewpoints" });
    expect(ref.current).toBe(button);
    expect(button.getAttribute("aria-expanded")).toBe("false");
    await user.click(button);
    expect(click).toHaveBeenCalledTimes(1);
    rerender(
      <Button ref={ref} kind="ghost" surface="stage" disabled onClick={click}>
        Viewpoints
      </Button>,
    );
    expect((button as HTMLButtonElement).disabled).toBe(true);
    await user.click(button);
    expect(click).toHaveBeenCalledTimes(1);
  });
});
