import type { ManagementMode } from "../../services/management-view";
import type { TestResult } from "../../services/contracts";

export function checkFix(mode: ManagementMode, test?: TestResult) {
  const code = test?.error?.code;
  if (mode === "tapo-c260") {
    if (code === "authentication_failed")
      return "Open Camera Account in the Tapo app under Device Settings → Advanced Settings. Confirm the local username and password, then update the sign-in here.";
    if (code === "stream_unavailable")
      return "Confirm that the camera can stream locally. In Details, try Standard quality for the H.264 stream.";
    if (code === "camera_unreachable")
      return "Confirm that the camera is online and that Camstream can reach its IP address on your network.";
  }
  if (mode === "import" && (code === "camera_unreachable" || code === "authentication_failed"))
    return "Start the camera in the Mac app and export fresh connection files. For a server on another machine, use the Mac’s network address.";
}
