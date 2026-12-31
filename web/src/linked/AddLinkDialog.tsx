import type { LinkInfo, NewLink } from "@meatspace/shared";
import { useState } from "react";
import { splitWords } from "../admin/shellWords";
import { errorText } from "../api";
import { Dialog } from "../ui/Dialog";
import { RadioOptions, TextArea, TextField } from "../ui/Field";
import { ErrorState } from "../ui/StatePatterns";
import { addLink } from "./linked";
import "./linked.css";

const WAYS = [
  { value: "ssh", label: "Reach it by its SSH address" },
  { value: "command", label: "Reach it by another command" },
  { value: "accept", label: "Use a key from the other Meatspace" },
];
type Way = "ssh" | "command" | "accept";

/** Adds a link: by the other machine's SSH address, or, under other ways, a command of its own or the other's key. */
export function AddLinkDialog({ onAdded, onClose }: { onAdded: (link: LinkInfo) => void; onClose: () => void }) {
  const [way, setWay] = useState<Way>("ssh");
  const [name, setName] = useState("");
  const [address, setAddress] = useState("");
  const [command, setCommand] = useState("");
  const [key, setKey] = useState("");
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string>();

  /** What's to be added, or what's wrong with what was typed. */
  const link = (): NewLink | string => {
    if (way === "accept") return { kind: "accept", name, key };
    if (way === "command") {
      const words = splitWords(command);
      return words?.length ? { kind: "dial", name, command: words } : "That command has an unclosed quote or is empty.";
    }
    const to = address.trim();
    if (!to || /^-|\s/.test(to)) return "An SSH address is one word, such as user@host.";
    return { kind: "dial", name, command: ["ssh", to] };
  };
  const add = () => {
    const asked = link();
    if (typeof asked === "string") return setError(asked);
    setAdding(true);
    setError(undefined);
    addLink(asked)
      .then(onAdded)
      .catch((e) => {
        setError(errorText(e));
        setAdding(false);
      });
  };
  const filled = name.trim() && { ssh: address, command, accept: key }[way].trim();
  return (
    <Dialog title="Add link" primary="Add" primaryDisabled={adding || !filled} onPrimary={add} onClose={onClose}>
      <p className="ms-dialog-text">
        A link connects this Meatspace with one on another machine.
        {way === "ssh" && " Add it here, then approve it there."}
      </p>
      <TextField label="Name" required value={name} onChange={(e) => setName(e.currentTarget.value)} />
      {way === "ssh" && (
        <>
          <TextField
            label="Its SSH address"
            required
            value={address}
            onChange={(e) => setAddress(e.currentTarget.value)}
            placeholder="user@host"
            autoCapitalize="none"
            autoCorrect="off"
          />
          <p className="ms-linked-hint">
            What you type after ssh to get into that machine from this one, without a password.
          </p>
        </>
      )}
      <details className="ms-linked-other">
        <summary>Other ways</summary>
        <RadioOptions label="How to connect" options={WAYS} value={way} onChange={(v) => setWay(v as Way)} stacked />
      </details>
      {way === "command" && (
        <>
          <TextField
            label="Command that reaches it"
            required
            value={command}
            onChange={(e) => setCommand(e.currentTarget.value)}
            autoCapitalize="none"
            autoCorrect="off"
          />
          <p className="ms-linked-hint">
            A command that runs on this machine and ends up on that one, such as ssh with its options. With anything but
            ssh, you copy a key over by hand.
          </p>
        </>
      )}
      {way === "accept" && (
        <>
          <TextArea
            label="Its key"
            required
            mono
            rows={3}
            value={key}
            onChange={(e) => setKey(e.currentTarget.value)}
          />
          <p className="ms-linked-hint">Add the link on that machine first: it shows a key to copy here.</p>
        </>
      )}
      {adding && <p className="ms-dialog-text">Asking the other machine…</p>}
      {error && <ErrorState message={error} />}
    </Dialog>
  );
}
