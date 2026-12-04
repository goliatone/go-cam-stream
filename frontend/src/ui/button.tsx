import type { ButtonHTMLAttributes, ComponentType, Ref } from "preact";

export type ButtonKind = "primary" | "secondary" | "ghost" | "danger";
/** The video has no danger button. */
export type StageKind = Exclude<ButtonKind, "danger">;

/**
 * The classes that draw a button: its kind, on the page or on the video, and
 * square when it shows only an icon. A link that acts as a button takes them
 * too.
 */
export const buttonClass = (kind: ButtonKind = "secondary", stage = false, square = false) =>
  `btn ${stage ? "stage" : "btn"}-${kind}${square ? " btn-icon" : ""}`;

type Props = ButtonHTMLAttributes<HTMLButtonElement> & {
  ref?: Ref<HTMLButtonElement> | undefined;
  /** An icon before the words. Without words the button is square, and its
      `aria-label` names it. */
  icon?: ComponentType | undefined;
} & (
    | { kind?: ButtonKind | undefined; surface?: "page" | undefined }
    | { kind?: StageKind | undefined; surface: "stage" }
  );

/**
 * A button of one kind: primary for the one main step of a view, secondary,
 * ghost for quiet steps such as Cancel or an icon, and danger for a step that
 * removes or interrupts something. On the video it takes the stage's colours.
 * It is a plain button unless `type` says otherwise.
 */
export function Button({ kind, surface, icon: Icon, class: extra, type = "button", children, ...props }: Props) {
  const look = buttonClass(kind, surface === "stage", Boolean(Icon) && children === undefined);
  return (
    <button type={type} class={extra ? `${look} ${extra}` : look} {...props}>
      {Icon && <Icon />}
      {children}
    </button>
  );
}
