import { cleanup, render, screen } from "@testing-library/preact";
import { createRef } from "preact";
import { afterEach, describe, expect, it } from "vitest";
import { Callout } from "./callout";

afterEach(cleanup);

const icon = (callout: Element) => callout.firstElementChild!;

describe("callout", () => {
  it("carries its tone in its fill and icon, info by default", () => {
    render(
      <>
        <Callout>Localhost is the server’s own machine.</Callout>
        <Callout tone="success">The camera has been removed.</Callout>
        <Callout tone="warning">2 people are watching.</Callout>
        <Callout tone="danger" title="Sign-in failed">
          The camera rejected the username or password.
        </Callout>
      </>,
    );
    const callouts = [...document.querySelectorAll(".callout")];
    expect(callouts.map((callout) => callout.getAttribute("data-tone"))).toEqual([
      "info",
      "success",
      "warning",
      "danger",
    ]);
    expect(
      callouts.map((callout) => icon(callout).querySelector("use")!.getAttribute("href")!.split("#")[1]),
    ).toEqual(["info", "success", "warning", "danger"]);
    // The icon is for sight, and whoever shows a callout decides whether it is
    // announced.
    for (const callout of callouts) {
      expect(icon(callout).getAttribute("aria-hidden")).toBe("true");
      expect(callout.getAttribute("role")).toBeNull();
    }
    const titled = callouts[3]!;
    expect(titled.querySelector(".callout-title")!.textContent).toBe("Sign-in failed");
    expect(titled.textContent).toBe("Sign-in failedThe camera rejected the username or password.");
  });

  it("puts its action after the words, and passes on its role, label, class and ref", () => {
    const ref = createRef<HTMLDivElement>();
    render(
      <Callout
        ref={ref}
        tone="warning"
        role="group"
        aria-labelledby="ask"
        class="rail-notice"
        action={
          <>
            <button type="button">Remove camera</button>
            <button type="button">Cancel</button>
          </>
        }
      >
        <p id="ask">Remove Front door?</p>
      </Callout>,
    );
    const group = screen.getByRole("group", { name: "Remove Front door?" });
    expect(group).toBe(ref.current);
    expect(group.className).toBe("callout rail-notice");
    const action = group.querySelector(".callout-action")!;
    expect([...action.children].map((button) => button.textContent)).toEqual(["Remove camera", "Cancel"]);
    expect(action.previousElementSibling?.textContent).toBe("Remove Front door?");
    // Without an action there is no empty row.
    render(<Callout role="status">No one is watching this camera.</Callout>);
    expect(screen.getByRole("status").querySelector(".callout-action")).toBeNull();
  });

  it("sits on glass on the video, which shows no success", () => {
    render(
      <Callout tone="warning" surface="stage" class="player-notice">
        Reconnecting…
      </Callout>,
    );
    const notice = document.querySelector(".player-notice")!;
    expect(notice.className).toBe("callout on-stage player-notice");
    expect(notice.getAttribute("data-tone")).toBe("warning");
    // @ts-expect-error A success callout on the video would carry no stage colours.
    void (<Callout tone="success" surface="stage" />);
  });
});
