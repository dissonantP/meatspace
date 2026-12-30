import type { LinkInfo, NewLink } from "@meatspace/shared";
import { useState } from "react";
import { splitWords } from "../admin/shellWords";
import { errorText } from "../api";
import { Dialog } from "../ui/Dialog";
import { RadioOptions, TextArea, TextField } from "../ui/Field";
import { ErrorState } from "../ui/StatePatterns";
import { addLink } from "./linked";

const WAYS = [
  { value: "dial", label: "This machine reaches it" },
  { value: "accept", label: "It reaches this machine" },
];

/** Adds a link: one this side dials, or one the other does with the key it gave. */
export function AddLinkDialog({ onAdded, onClose }: { onAdded: (link: LinkInfo) => void; onClose: () => void }) {
  const [kind, setKind] = useState<NewLink["kind"]>("dial");
  const [name, setName] = useState("");
  const [command, setCommand] = useState("ssh ");
  const [key, setKey] = useState("");
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string>();
  const add = () => {
    const words = splitWords(command);
    if (kind === "dial" && !words?.length) return setError("That command has an unclosed quote or is empty.");
    setAdding(true);
    setError(undefined);
    addLink(kind === "dial" ? { kind, name, command: words as string[] } : { kind, name, key })
      .then(onAdded)
      .catch((e) => {
        setError(errorText(e));
        setAdding(false);
      });
  };
  return (
    <Dialog title="Add link" primary="Add" primaryDisabled={adding} onPrimary={add} onClose={onClose}>
      <TextField label="Name" required value={name} onChange={(e) => setName(e.currentTarget.value)} />
      <RadioOptions label="Which way" options={WAYS} value={kind} onChange={(v) => setKind(v as NewLink["kind"])} />
      {kind === "dial" ? (
        <TextField
          label="Command that reaches it"
          required
          value={command}
          onChange={(e) => setCommand(e.currentTarget.value)}
          placeholder="ssh user@host"
        />
      ) : (
        <TextArea label="Its key" required mono rows={3} value={key} onChange={(e) => setKey(e.currentTarget.value)} />
      )}
      {error && <ErrorState message={error} />}
    </Dialog>
  );
}
