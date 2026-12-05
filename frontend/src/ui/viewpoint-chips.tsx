import type { Viewpoint } from "../services/contracts";
import { Button } from "./button";

export function ViewpointChips({ items, selected, disabled, recall }: {
  items: readonly Viewpoint[];
  selected: string | undefined;
  disabled: boolean;
  recall(item: Viewpoint): void;
}) {
  return <div class="viewpoint-chips" role="group" aria-label="Viewpoints">
    {items.map((item, index) => <Button key={item.id} kind={selected === item.id ? "primary" : "secondary"}
      class={item.managed ? "" : "on-camera"} aria-label={item.managed ? item.name : `${item.name}, on camera`}
      aria-pressed={selected === item.id} disabled={disabled} onClick={() => recall(item)}>
      <span aria-hidden="true">{index + 1}</span> {item.name}
    </Button>)}
  </div>;
}
