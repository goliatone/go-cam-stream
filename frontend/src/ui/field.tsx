import { cloneElement, type ComponentChildren, type VNode } from "preact";
import { useId } from "preact/hooks";

type Control = VNode<{ id?: string; class?: string; "aria-describedby"?: string; "aria-invalid"?: unknown }>;

/**
 * A label above its control, with hints and an error below it. The control,
 * the only child, gets an id for the label and is described by the hints,
 * then the error, then any ids it names itself, such as a hint that two fields
 * share. An error marks the control invalid and is announced as it appears.
 * Text inputs take the bordered field look; addresses and codes are mono.
 */
export function Field({
  label,
  hint,
  error,
  mono = false,
  look,
  children,
}: {
  label: ComponentChildren;
  /** One hint or several; empty ones are left out. */
  hint?: ComponentChildren | ComponentChildren[];
  error?: ComponentChildren;
  mono?: boolean;
  look?: "quiet" | "soft";
  children: Control;
}) {
  const id = useId();
  const own = children.props;
  const input = own.id ?? `${id}i`;
  const hints = (Array.isArray(hint) ? hint : [hint])
    .map((text, n) => [`${id}h${n}`, text] as const)
    .filter(([, text]) => text || text === 0);
  const described = [...hints.map(([key]) => key), ...(error ? [`${id}e`] : []), own["aria-describedby"]]
    .filter(Boolean)
    .join(" ");
  const inputClass = children.type === "input" ? (mono ? "input mono" : "input") : undefined;
  return (
    <div class="field" style={look ? { "--field": look === "soft" ? "var(--raised)" : "transparent" } : undefined}>
      <label for={input}>{label}</label>
      {cloneElement(children, {
        id: input,
        class: [inputClass, own.class].filter(Boolean).join(" ") || undefined,
        "aria-invalid": error ? true : own["aria-invalid"],
        "aria-describedby": described || undefined,
      })}
      {hints.map(([key, text]) => (
        <p key={key} id={key} class="hint">
          {text}
        </p>
      ))}
      {error && (
        <p id={`${id}e`} class="hint error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
