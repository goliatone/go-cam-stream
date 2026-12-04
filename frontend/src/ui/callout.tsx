import type { ComponentChildren, HTMLAttributes, Ref } from "preact";
// The icon comes straight from the sprite rather than through icon.tsx. The
// viewer's entry and the views loaded on demand share this module, and when it
// imported icon.tsx the bundler moved Preact and the shared components out of
// the entry into a chunk of their own, adding about 400 bytes to the first load.
import sprite from "../components/icons.svg?no-inline";

export type CalloutTone = "info" | "success" | "warning" | "danger";
/** The video shows no success. */
export type StageTone = Exclude<CalloutTone, "success">;

type Props = Omit<HTMLAttributes<HTMLDivElement>, "title"> & {
  ref?: Ref<HTMLDivElement> | undefined;
  /** A short line before the words. */
  title?: ComponentChildren;
  /** What to do about it, such as buttons, in a row after the words. */
  action?: ComponentChildren;
} & (
    | { tone?: CalloutTone | undefined; surface?: "page" | undefined }
    | { tone?: StageTone | undefined; surface: "stage" }
  );

/**
 * A note with a tone: information, success, a warning to act on first, or a
 * problem. Its fill and icon carry the tone, and its words say what to do. On
 * the video it sits on glass. It has no role of its own, so whoever shows it
 * decides whether it is announced.
 */
export function Callout({ tone = "info", surface, title, action, class: extra, children, ...props }: Props) {
  const look = surface === "stage" ? "callout on-stage" : "callout";
  return (
    <div class={extra ? `${look} ${extra}` : look} data-tone={tone} {...props}>
      <svg width={18} height={18} aria-hidden="true" focusable="false">
        <use href={`${sprite}#${tone}`} />
      </svg>
      <div>
        {title && <p class="callout-title">{title}</p>}
        {children}
        {action && <div class="callout-action">{action}</div>}
      </div>
    </div>
  );
}
