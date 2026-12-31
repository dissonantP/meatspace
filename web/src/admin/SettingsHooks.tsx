import type { SettingsHook } from "@meatspace/shared";
import { useState } from "react";
import { errorText, postJson } from "../api";
import { Dialog } from "../ui/Dialog";
import { TextField } from "../ui/Field";
import { Icon } from "../ui/Icon";
import { ErrorState } from "../ui/StatePatterns";
import { ListRow } from "./ListRow";
import { DASHED_PATTERN, dashedNameProblem } from "./names";

type Props = { hooks: SettingsHook[]; onMoved: () => void };

/** The hooks in Meatspace's settings.json, which no other machine gets until they're moved into a folder that's copied. */
export function SettingsHooks({ hooks, onMoved }: Props) {
  const [open, setOpen] = useState<SettingsHook>();
  return (
    <>
      {hooks.map((hook) => (
        <ListRow
          key={hook.id}
          icons={<Icon name="code" />}
          title={hook.command}
          onOpen={() => setOpen(hook)}
          name={hook.name || hook.command}
          detail={hook.events.join(", ")}
        />
      ))}
      {open && <MoveDialog hook={open} onMoved={onMoved} onClose={() => setOpen(undefined)} />}
    </>
  );
}

type MoveProps = { hook: SettingsHook; onMoved: () => void; onClose: () => void };

function MoveDialog({ hook, onMoved, onClose }: MoveProps) {
  const [name, setName] = useState(hook.name);
  const [error, setError] = useState<string>();
  const move = () => {
    setError(undefined);
    postJson("/api/sharing/move", { id: hook.id, name }).then(
      () => {
        onMoved();
        onClose();
      },
      (e) => setError(errorText(e)),
    );
  };
  const shows = (
    <>
      <p className="ms-dialog-text">Events: {hook.events.join(", ")}</p>
      <pre className="ms-share-code">{hook.command}</pre>
    </>
  );
  if (hook.why)
    return (
      <Dialog title="This hook can't be copied yet" onClose={onClose}>
        {shows}
        <p className="ms-dialog-text">{hook.why}. Change it in settings.json, then come back to it here.</p>
      </Dialog>
    );
  return (
    <Dialog title="Make this hook copyable" primary="Move it" onPrimary={move} onClose={onClose}>
      {shows}
      <TextField
        label="Name"
        hint="Lowercase letters, digits and dashes, like run-tests."
        required
        pattern={DASHED_PATTERN}
        error={dashedNameProblem(name)}
        autoCapitalize="none"
        spellCheck={false}
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <p className="ms-dialog-text ms-share-moves">
        It moves out of your Claude settings file into its own folder, ~/.claude/skills/
        {dashedNameProblem(name) ? "<name>" : name}, and runs from there. Claude sessions already open don't run it
        until restarted.
      </p>
      {error && <ErrorState message={error} />}
    </Dialog>
  );
}
