import type { SettingsHook } from "@meatspace/shared";
import { useState } from "react";
import { errorText, postJson } from "../api";
import { Dialog } from "../ui/Dialog";
import { TextField } from "../ui/Field";
import { Icon } from "../ui/Icon";
import { Row } from "../ui/Row";
import { ErrorState } from "../ui/StatePatterns";
import { DASHED_PATTERN, dashedNameProblem } from "./names";

type Props = { hooks: SettingsHook[]; onMoved: () => void };

/** The hooks in Meatspace's settings.json, which no other machine gets until they're moved into a shared folder. */
export function SettingsHooks({ hooks, onMoved }: Props) {
  const [open, setOpen] = useState<SettingsHook>();
  return (
    <>
      <p className="ms-dialog-text ms-share-command">
        Hooks in your Claude settings file, which aren't copied. Open one to share it:
      </p>
      {hooks.map((hook) => (
        <Row key={hook.id} icons={<Icon name="code" />} title={hook.command} onOpen={() => setOpen(hook)}>
          {hook.name || hook.command} <span className="ms-row-detail">· {hook.events.join(", ")}</span>
        </Row>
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
      <Dialog title="Can't share this hook" onClose={onClose}>
        {shows}
        <p className="ms-dialog-text">{hook.why}. Change it in settings.json, then share it here.</p>
      </Dialog>
    );
  return (
    <Dialog title="Share this hook" primary="Share" onPrimary={move} onClose={onClose}>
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
