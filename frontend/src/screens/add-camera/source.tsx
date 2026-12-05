import type { ManagementMode } from "../../services/management-view";
import { Button } from "../../ui/button";
import { RadioCard } from "../../ui/choice";

export const sourceNames = {
  manual: "Network camera (RTSP)",
  "tapo-c260": "TP-Link Tapo C260",
  import: "Mac running the Camstream app",
} as const;

const sources = [
  ["manual", sourceNames["manual"], "An RTSP address and the camera’s sign-in, if it uses one."],
  ["tapo-c260", sourceNames["tapo-c260"], "The camera’s address and a Camera Account from the Tapo app."],
  ["import", sourceNames["import"], "The connection files exported from the Mac app."],
] as const;

export function Source({ mode, onSelect, onContinue, disabled }: {
  mode: ManagementMode;
  onSelect(mode: ManagementMode): void;
  onContinue(): void;
  disabled: boolean;
}) {
  return <form onSubmit={event => { event.preventDefault(); onContinue(); }}>
    <fieldset disabled={disabled}>
      <legend>What are you adding?</legend>
      <div class="add-choices">
        {sources.map(([value, title, description]) =>
          <RadioCard key={value} name="camera-source" value={value} checked={mode === value} onChange={() => onSelect(value)}>
            <strong>{title}</strong>
            <span>{description}</span>
          </RadioCard>
        )}
      </div>
      <div class="page-head">
        <p class="hint">If you’re unsure, choose Network camera.</p>
        <Button kind="primary" type="submit">Continue</Button>
      </div>
    </fieldset>
  </form>;
}
