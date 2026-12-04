import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { afterEach, expect, it, vi } from "vitest";
import SpeakerSettingsPanel from "./speaker-settings";
import { CSRF_HEADER } from "../services/contracts";
import { ManagementClient } from "../services/management-api";

const catalog = { runtime_epoch: "epoch", generation: 1 };
const configured = (revision: number, enabled: boolean) => ({
  revision, enabled, catalog_revision: catalog, state: enabled ? "verified" : "needs_check",
});
const draft = (revision: number, checked = false, tested = false) => ({
  id: "draft", revision, checked, tested, expires_at: new Date(Date.now() + 60_000).toISOString(),
});
function fixture(handler: (path: string, init: RequestInit | undefined) => Response | Promise<Response>) {
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    return path === "/api/csrf" ? Response.json({ header_name: CSRF_HEADER, token: "token" }) : handler(path, init);
  });
  const refreshed = vi.fn(async () => {});
  const view = render(<SpeakerSettingsPanel camera="c260" client={new ManagementClient(fetcher)} onSaved={refreshed} disabled={false} />);
  return { ...view, refreshed, fetcher };
}
const press = async (name: string) => fireEvent.click(await screen.findByRole("button", { name }));
afterEach(cleanup);

it("checks first, plays only on explicit request, and confirms before enabling", async () => {
  const { fetcher, refreshed } = fixture((path, init) => {
    expect(init?.credentials).toBe("same-origin");
    if (init?.method === "GET") return Response.json(configured(1, false));
    if (path.endsWith("/drafts")) return Response.json(draft(1));
    if (path.endsWith("/check")) return Response.json(draft(2, true));
    if (path.endsWith("/verify")) return Response.json(draft(3, true, true));
    expect(path.endsWith("/save")).toBe(true);
    expect(JSON.parse(String(init?.body))).toEqual({ expected_revision: 3, confirmed: true });
    return Response.json(configured(2, true));
  });
  await press("Check speaker");
  await screen.findByRole("button", { name: "Play test tone" });
  expect(fetcher.mock.calls.some(([path]) => String(path).endsWith("/verify"))).toBe(false);
  await press("Play test tone");
  await press("I heard it. Enable speaker");
  await screen.findByText("The speaker is verified and enabled.");
  expect(refreshed).toHaveBeenCalledOnce();
});

it("keeps the verified speaker visible and discards stale replacement proof", async () => {
  const { fetcher } = fixture((path, init) => {
    if (init?.method === "GET") return Response.json(configured(4, true));
    if (init?.method === "DELETE") return new Response(null, { status: 204 });
    if (path.endsWith("/drafts")) return Response.json(draft(1));
    if (path.endsWith("/check")) return Response.json(draft(2, true));
    if (path.endsWith("/verify")) return Response.json(draft(3, true, true));
    return Response.json({ error: { code: "catalog_revision_conflict" } }, { status: 409 });
  });
  await press("Verify replacement setup");
  await press("Play test tone");
  await press("I heard it. Save replacement");
  await screen.findByRole("alert");
  await screen.findByRole("button", { name: "Verify replacement setup" });
  expect(screen.queryByRole("button", { name: "I heard it. Save replacement" })).toBeNull();
  expect(fetcher).toHaveBeenCalledWith(expect.stringMatching(/drafts\/draft$/), expect.objectContaining({ method: "DELETE", keepalive: true }));
});

it("cancels the result of a tone that completes after the drawer closes", async () => {
  let complete!: (response: Response) => void;
  const tone = new Promise<Response>(resolve => { complete = resolve; });
  const { unmount, fetcher } = fixture((path, init) => {
    if (init?.method === "GET") return Response.json(configured(1, false));
    if (init?.method === "DELETE") return new Response(null, { status: 204 });
    if (path.endsWith("/drafts")) return Response.json(draft(1));
    if (path.endsWith("/check")) return Response.json(draft(2, true));
    return tone;
  });
  await press("Check speaker");
  await press("Play test tone");
  await waitFor(() => expect(fetcher.mock.calls.some(([path]) => String(path).endsWith("/verify"))).toBe(true));
  unmount();
  complete(Response.json(draft(3, true, true)));
  await waitFor(() => expect(fetcher.mock.calls.filter(([, init]) => init?.method === "DELETE").map(([, init]) => init?.body))
    .toEqual(['{"expected_revision":2}', '{"expected_revision":3}']));
});
