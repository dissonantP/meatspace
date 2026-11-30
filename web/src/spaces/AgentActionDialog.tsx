import { type ReactNode, useState } from "react";
import { errorText } from "../api";
import { Dialog } from "../ui/Dialog";
import { ErrorState } from "../ui/StatePatterns";

/**
 * Confirms something done to a space's agent (a new conversation, a restart): `run` once confirmed,
 * then `onDone`; if it fails, why, with the dialog left open to try again.
 */
export function AgentActionDialog({
  title,
  primary,
  running,
  run,
  onDone,
  onClose,
  children,
}: {
  title: string;
  /** The button's label. */
  primary: string;
  /** Its label while `run` is going. */
  running: string;
  run: () => Promise<unknown>;
  onDone: () => void;
  onClose: () => void;
  /** What else it does, if anything. */
  children?: ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const go = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await run();
      onDone();
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };
  return (
    <Dialog
      title={title}
      narrow
      primary={busy ? running : primary}
      primaryDisabled={busy}
      onPrimary={() => void go()}
      onClose={onClose}
    >
      {children}
      {error && <ErrorState message={error} />}
    </Dialog>
  );
}
