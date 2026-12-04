import type { ComponentChildren } from "preact";
import { duration, useTick } from "./status";

/**
 * What a camera's thumbnail shows. Live video or a server snapshot would be new
 * kinds, drawn here, with no change to the thumbnail, the rail or the grid.
 */
export type PreviewSource =
  | { kind: "none" }
  /** The last frame this page played of the camera, kept at `at` (performance.now()). */
  | { kind: "frame"; url: string; at: number };

/**
 * A thumbnail's picture: the camera's last frame, with how long ago it was seen
 * when `age` is set, or `placeholder` when there is no picture. A kind this page
 * does not know shows the placeholder.
 */
export function TilePreview({
  source,
  age,
  placeholder,
}: {
  source: PreviewSource;
  age: boolean;
  placeholder: ComponentChildren;
}) {
  if (source.kind !== "frame") return <>{placeholder}</>;
  return (
    <>
      <img src={source.url} alt="" />
      {age && <Age at={source.at} />}
    </>
  );
}

function Age({ at }: { at: number }) {
  useTick(true);
  const ago = performance.now() - at;
  return <span class="thumb-age">Seen {ago < 3000 ? "just now" : `${duration(ago)} ago`}</span>;
}
