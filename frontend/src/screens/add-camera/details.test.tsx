import { cleanup, render, screen } from "@testing-library/preact";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { Details } from "./details";

afterEach(cleanup);

function form(mode: Parameters<typeof Details>[0]["mode"]) {
  const onCheck = vi.fn();
  const onImport = vi.fn();
  render(<Details mode={mode} disabled={false} onCheck={onCheck} onImport={onImport} onBack={vi.fn()} />);
  return { user: userEvent.setup(), onCheck, onImport };
}

it("moves pasted credentials into the sign-in fields", async () => {
  const { user, onCheck } = form("manual");
  await user.type(screen.getByLabelText("Camera name"), "Porch");
  const address = screen.getByLabelText("RTSP address") as HTMLInputElement;
  await user.click(address);
  await user.paste("rtsp://first%40name:p%40ss@camera.test:8554/video");
  expect(address.value).toBe("rtsp://camera.test:8554/video");
  expect((screen.getByLabelText("Username") as HTMLInputElement).value).toBe("first@name");
  await user.click(screen.getByRole("button", { name: "Check connection" }));
  expect(onCheck).toHaveBeenCalledWith({
    name: "Porch", endpoint: "rtsp://camera.test:8554/video", authentication: "credentials",
    credentials: { username: "first@name", password: "p@ss" },
  });
});

it("builds the selected Tapo stream using the local Camera Account", async () => {
  const { user, onCheck } = form("tapo-c260");
  await user.type(screen.getByLabelText("Camera name"), "Porch");
  await user.type(screen.getByLabelText("Camera IP address or hostname"), "camera.test");
  await user.selectOptions(screen.getByLabelText("Stream quality"), "stream2");
  await user.type(screen.getByLabelText("Camera Account username"), "local");
  await user.type(screen.getByLabelText("Camera Account password"), "camera-password");
  await user.click(screen.getByRole("button", { name: "Check connection" }));
  expect(onCheck).toHaveBeenCalledWith({
    name: "Porch", endpoint: "rtsp://camera.test/stream2", authentication: "credentials",
    credentials: { username: "local", password: "camera-password" },
  });
});

it("requires the exported YAML and accepts an optional private file", async () => {
  const { user, onImport } = form("import");
  const button = screen.getByRole("button", { name: "Read connection files" });
  await user.click(button);
  expect(screen.getByRole("alert").textContent).toContain("Add the exported .yaml file.");
  const yaml = new File(["camera: fixture"], "connection.yaml");
  const env = new File(["key=value"], "connection.env");
  await user.upload(screen.getByLabelText("Exported connection files"), [yaml, env]);
  await user.click(button);
  expect(onImport).toHaveBeenCalledWith(yaml, env);
});
