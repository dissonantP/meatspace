import type { LinkedMachine } from "@meatspace/shared";
import { type CSSProperties, useState } from "react";
import { errorText } from "../api";
import { type Spaces, spaceOptions } from "../spaces/spaces";
import { Dialog } from "../ui/Dialog";
import { Switch } from "../ui/Field";
import { ErrorState } from "../ui/StatePatterns";
import { shareSpaces } from "./linked";

/** Picks which of this Meatspace's spaces the agents of a linked one can message. */
export function ShareDialog({ linked, data, onClose }: { linked: LinkedMachine; data: Spaces; onClose: () => void }) {
  const [shared, setShared] = useState(() => new Set(linked.shared));
  const [error, setError] = useState<string>();
  const set = (id: string, on: boolean) => {
    const next = new Set(shared);
    if (on) next.add(id);
    else next.delete(id);
    setShared(next);
  };
  const save = () => {
    setError(undefined);
    shareSpaces(linked.machine, [...shared])
      .then(onClose)
      .catch((e) => setError(errorText(e)));
  };
  return (
    <Dialog title={`Spaces ${linked.machine} can message`} primary="Save" narrow onPrimary={save} onClose={onClose}>
      <div className="ms-linked-pick">
        {spaceOptions(data).map(({ value, label, depth }) => (
          <div key={value} style={{ "--depth": depth } as CSSProperties}>
            <Switch label={label} checked={shared.has(value)} onChange={(on) => set(value, on)} />
          </div>
        ))}
      </div>
      {error && <ErrorState message={error} />}
    </Dialog>
  );
}
