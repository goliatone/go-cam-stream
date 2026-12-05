import { describe, expect, it } from "vitest";
import table from "../../../data/api/web_routes.json";

// The router imports the same table the Go handler serves (data/api/web_routes.go).
// The typed assignment is the contract check: npm run typecheck fails when the
// table's shape changes.
const routes: readonly { readonly name: string; readonly path: string }[] =
  table.routes;

describe("web route table", () => {
  it("names the shell's addresses", () => {
    expect(
      Object.fromEntries(routes.map(({ name, path }) => [name, path])),
    ).toMatchObject({
      live: "/live",
      wall: "/live/wall",
      cameras: "/cameras",
      camera: "/cameras/{camera_id}",
      camera_connection: "/cameras/{camera_id}/connection",
      camera_pan_tilt: "/cameras/{camera_id}/pan-tilt",
      camera_patrol: "/cameras/{camera_id}/patrol",
    });
  });

  it("keeps the shapes the server validates", () => {
    for (const { name, path } of routes) {
      expect(name).toMatch(/^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/);
      const [first, ...rest] = path.split("/").slice(1);
      expect(first).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
      expect(
        rest.filter((segment) => segment === "{camera_id}").length,
      ).toBeLessThanOrEqual(1);
      for (const segment of rest)
        expect(segment).toMatch(/^(?:[a-z0-9]+(?:-[a-z0-9]+)*|\{camera_id\})$/);
    }
    expect(new Set(routes.map(({ name }) => name)).size).toBe(routes.length);
    expect(new Set(routes.map(({ path }) => path)).size).toBe(routes.length);
  });
});
