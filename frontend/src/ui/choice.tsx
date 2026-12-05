import type { ComponentChildren, GenericEventHandler } from "preact";

/**
 * A checkbox and its words. The switch look shows a setting that is on or
 * off, and screen readers announce it as a switch. Both stay native
 * checkboxes, so Space toggles them as the browser does.
 */
export function Checkbox({
  label,
  look = "check",
  ...input
}: {
  label: ComponentChildren;
  look?: "check" | "switch";
  name?: string;
  checked?: boolean;
  defaultChecked?: boolean;
  disabled?: boolean;
  "aria-describedby"?: string | undefined;
  onChange?: GenericEventHandler<HTMLInputElement>;
}) {
  return (
    <label class={look}>
      <input type="checkbox" role={look === "switch" ? "switch" : undefined} {...input} />
      {label}
    </label>
  );
}

/**
 * One choice among a few, drawn as one control: a group of native radios, so
 * the arrow keys move the choice as the browser does.
 */
export function Segmented<T extends string>({
  label,
  name,
  options,
  value,
  disabled,
  onChange,
}: {
  label: string;
  name: string;
  options: readonly (readonly [value: T, words: string])[];
  value: T | undefined;
  disabled?: boolean | undefined;
  onChange(value: T): void;
}) {
  return (
    <div class="segmented" role="radiogroup" aria-label={label}>
      {options.map(([option, words]) => (
        <label key={option} class="segment">
          <input type="radio" name={name} checked={option === value} disabled={disabled} onChange={() => onChange(option)} />
          <span>{words}</span>
        </label>
      ))}
    </div>
  );
}

export function RadioCard({ name, value, checked, onChange, children }: {
  name: string;
  value: string;
  checked: boolean;
  onChange(): void;
  children: ComponentChildren;
}) {
  return <label class="radio-card">
    <input type="radio" name={name} value={value} checked={checked} onChange={onChange} />
    <span>{children}</span>
  </label>;
}
