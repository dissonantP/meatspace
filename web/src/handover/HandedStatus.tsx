import type { HandoverGrant } from "@meatspace/shared";
import { useState } from "react";
import { RemoveOld } from "./RemoveOld";
import "./handover.css";

const time = (at: string) => new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

export const handedText = ({ state, to, expiresAt }: HandoverGrant) =>
  ({
    offered: `Offered to ${to} until ${time(expiresAt)}`,
    frozen: `Handing over to ${to}`,
    committed: `Sent to ${to}, waiting for it to confirm`,
    done: `Handed to ${to}`,
  })[state];

export const removeLabel = ({ spaces }: HandoverGrant) =>
  spaces.length === 1 ? "Remove old copy" : `Remove ${spaces.length} old copies`;

/** On a space that's held for a hand-over, or was handed over: that it is, and removing the old copy. */
export function HandedStatus({ grant, onRemoved }: { grant: HandoverGrant; onRemoved: () => void }) {
  const [removing, setRemoving] = useState(false);
  return (
    <div className="ms-handed" role="status">
      <span>{handedText(grant)}</span>
      <span className="ms-handover-muted">Read only</span>
      {grant.state === "done" && (
        <button type="button" onClick={() => setRemoving(true)}>
          {removeLabel(grant)}
        </button>
      )}
      {removing && (
        <RemoveOld
          grant={grant}
          onClose={() => setRemoving(false)}
          onRemoved={() => {
            setRemoving(false);
            onRemoved();
          }}
        />
      )}
    </div>
  );
}
