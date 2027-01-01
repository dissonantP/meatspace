import type { Terminal } from "@meatspace/shared";
import { useEffect, useId, useState } from "react";
import { ToCopy } from "../admin/MachineStatus";
import { errorText } from "../api";
import { linkedParts } from "../linked/address";
import type { Space } from "../spaces/spaces";
import { TerminalView } from "../terminals/TerminalView";
import { checkLogin, closeTerminal, createTerminal, renameTerminal, useTerminals } from "../terminals/terminals";
import { IconButton } from "../ui/Icon";
import { RenameDialog } from "../ui/RenameDialog";
import { EmptyState, ErrorState, LoadingState } from "../ui/StatePatterns";
import { Tabs, tabId } from "../ui/Tabs";
import "./terminals.css";

/** What a terminal's tab says: its name, else what runs in it. */
export const terminalLabel = (t: Terminal) => t.name || t.foreground || "Terminal";

type Props = {
  space: Space;
  /** The open terminal, as the URL names it; the first when it names none (or one that's gone). */
  open?: string;
  /** Opens a terminal (none: the first); `replace` for a correction Back shouldn't stop at. */
  onOpen: (id: string | undefined, replace?: boolean) => void;
};

/** Why there are no terminals. A line after the first is the command that puts it right. */
function Unavailable({ error, onRetry }: { error: string; onRetry: () => void }) {
  const [why = "", command] = error.split("\n");
  return (
    <div className="ms-terminals-unavailable">
      <ErrorState message={why} onRetry={onRetry} />
      {command && <ToCopy label="Command" text={command} />}
    </div>
  );
}

/** A space's Terminals tab: a tab per terminal, with rename and close on the open one, New terminal (opens at once in the space's folder), and the open terminal. */
export function Terminals({ space, open, onOpen }: Props) {
  // A linked Meatspace's space is under both ids here, and its terminals are asked of that one, by its own.
  const linked = linkedParts(space.id);
  const link = linked?.link;
  const spaceId = linked?.space ?? space.id;
  const { terminals: all, error: listError, refresh } = useTerminals(link);
  const [dialog, setDialog] = useState<Terminal>();
  const [error, setError] = useState<string>();
  const panel = useId();
  const terminals = all?.filter((t) => t.spaceId === spaceId);
  const shown = terminals?.find((t) => t.id === open) ?? terminals?.[0];

  // A URL naming a terminal that's gone shows the first one, and says so.
  useEffect(() => {
    if (terminals && open && shown?.id !== open) onOpen(shown?.id, true);
  }, [terminals, open, shown, onOpen]);

  const close = async (t: Terminal) => {
    setError(undefined);
    const next = terminals?.filter((x) => x.id !== t.id)[0];
    try {
      await closeTerminal(t.id, link);
      onOpen(next?.id, true);
    } catch (e) {
      setError(errorText(e));
    }
  };

  /** A new terminal opens at once, in the space's folder. */
  const add = async () => {
    setError(undefined);
    try {
      onOpen((await createTerminal({ spaceId }, link)).id);
    } catch (e) {
      setError(errorText(e));
    }
  };

  if (!terminals) return listError ? <Unavailable error={listError} onRetry={refresh} /> : <LoadingState />;
  return (
    <div className="ms-terminals">
      <div className="ms-terminals-strip">
        {shown && (
          <Tabs
            label="Terminals"
            tabs={terminals.map((t) => ({ value: t.id, label: terminalLabel(t) }))}
            value={shown.id}
            onChange={(id) => onOpen(id)}
            panel={panel}
            actions={(id) =>
              id === shown.id && (
                <>
                  <IconButton name="pencil" label="Rename" className="ghost" onClick={() => setDialog(shown)} />
                  <IconButton name="x" label="Close" className="ghost" onClick={() => void close(shown)} />
                </>
              )
            }
          />
        )}
        <IconButton name="plus" label="New terminal" className="ghost" onClick={() => void add()} />
      </div>
      {error && <ErrorState message={error} />}
      {shown ? (
        <div className="ms-terminals-view" role="tabpanel" id={panel} aria-labelledby={tabId(panel, shown.id)}>
          <TerminalView key={shown.id} paneId={shown.id} link={link} onDrop={checkLogin} />
        </div>
      ) : (
        <EmptyState label="No terminals" />
      )}
      {dialog && (
        <RenameDialog
          title="Rename terminal"
          name={dialog.name}
          onRename={(to) => renameTerminal(dialog.id, to, link)}
          onClose={() => setDialog(undefined)}
        />
      )}
    </div>
  );
}
