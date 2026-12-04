import { useEffect, useRef } from "preact/hooks";
import { CameraIcon } from "../../components/icon";
import { href } from "../../shell/router";
import { buttonClass } from "../../ui/button";

/**
 * A camera page's answer for a camera outside the requester's list. It is the
 * same whether the camera never existed, was removed or is not shared with
 * them, and it never shows the ID from the address, so it tells nothing about
 * cameras they cannot see. With `focus` it takes focus, as when the camera on
 * the page is removed.
 */
export function NotAvailable({ focus = false }: { focus?: boolean }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (focus) heading.current?.focus();
  }, []);
  return (
    <main id="viewer" class="catalog-message" tabIndex={-1}>
      <CameraIcon />
      <h1 ref={heading} tabIndex={-1}>
        Camera not available
      </h1>
      <p>It may have been removed, or it isn’t shared with you.</p>
      <a class={buttonClass("primary")} href={href("cameras")}>
        Go to Cameras
      </a>
    </main>
  );
}
