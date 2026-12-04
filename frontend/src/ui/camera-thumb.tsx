import type { ComponentChildren } from "preact";
import { TilePreview, type PreviewSource } from "../components/tile-preview";
import { CameraIcon } from "../components/icon";

/**
 * A camera's picture in a rail row or a grid tile: the last frame this page
 * played of it, or a placeholder that looks the same for every camera, so no
 * camera's look depends on its place among the others. The placeholder shows
 * the camera's number key, under the camera icon in a tile and alone in a
 * row's square, where a camera without a key shows the icon. Everything here
 * is drawn, not read: the row or tile around it names the camera and its
 * shortcut.
 */
export function CameraThumb({
  source,
  shortcut,
  size = "tile",
  children,
}: {
  source: PreviewSource;
  /** The number key that opens the camera, 1 to 9, if it has one. */
  shortcut?: number | undefined;
  /** A rail row's square, or a grid tile's picture, which shows the frame's age. */
  size?: "row" | "tile";
  /** Drawn over the picture, such as the rail's status mark. */
  children?: ComponentChildren;
}) {
  const camera = <CameraIcon />;
  const key = shortcut === undefined ? undefined : String(shortcut);
  return (
    <span class="camera-thumb" data-size={size}>
      <TilePreview
        source={source}
        age={size === "tile"}
        placeholder={
          size === "row" ? (
            key ? <span class="thumb-key" aria-hidden="true">{key}</span> : camera
          ) : (
            <>
              {camera}
              {key && <kbd aria-hidden="true">{key}</kbd>}
            </>
          )
        }
      />
      {children}
    </span>
  );
}
