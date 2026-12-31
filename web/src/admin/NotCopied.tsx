import { HeldFile, HeldTo, SECRET_NAMED, type Sharing } from "@meatspace/shared";
import { useEffect, useRef, useState } from "react";
import { api, deleteJson, errorText, postJson } from "../api";
import { Dialog } from "../ui/Dialog";
import { Icon } from "../ui/Icon";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { useList } from "../useList";
import { ListRow } from "./ListRow";
import { Panel } from "./Panel";
import { written } from "./ReviewDialog";
import { sentence } from "./sentence";
import "./sharing.css";

type Left = Sharing["left"][number];

/** Why a file isn't copied, as its row says it. */
function reason({ why, changed }: Left) {
  if (changed) return "Changed since you copied it, so it's held back again";
  return why === SECRET_NAMED ? `Held back: ${why}` : sentence(why);
}

type Props = { left: Left[]; open: boolean; onSent: () => void };

/** Each file here that isn't copied, and why: closed to a count, unless the address names it. */
export function NotCopied({ left, open, onSent }: Props) {
  const details = useRef<HTMLDetailsElement>(null);
  const [sending, setSending] = useState<string>();
  useEffect(() => {
    if (!open || !details.current) return;
    details.current.open = true;
    details.current.scrollIntoView({ block: "center" });
  }, [open]);
  return (
    <Panel title="Not copied">
      <details ref={details} className="ms-not-copied ms-whole-rows">
        <summary>{left.length === 1 ? "1 file" : `${left.length} files`}</summary>
        {left.map((file) => (
          <ListRow
            key={file.path}
            icons={<Icon name="slash" />}
            name={file.path}
            detail={reason(file)}
            actions={
              file.sendable && (
                <button type="button" aria-label={`Copy ${file.path} anyway`} onClick={() => setSending(file.path)}>
                  Copy anyway
                </button>
              )
            }
          />
        ))}
      </details>
      {sending && <SendDialog path={sending} onSent={onSent} onClose={() => setSending(undefined)} />}
    </Panel>
  );
}

/** The files the user has had copied although their name suggests a secret, each to take back. */
export function SentAnyway({ paths, left, onHeld }: { paths: string[]; left: Left[]; onHeld: () => void }) {
  const [failed, setFailed] = useState<string>();
  const holdBack = (path: string) => {
    setFailed(undefined);
    deleteJson("/api/sharing/held", { path }).then(onHeld, (e) => setFailed(errorText(e)));
  };
  return (
    <Panel title="Copied anyway" about="Machines that already have it keep it, without later changes.">
      {failed && <ErrorState message={failed} />}
      <div className="ms-whole-rows">
        {paths.map((path) => (
          <ListRow
            key={path}
            icons={<Icon name="code" />}
            name={path}
            detail={left.some((l) => l.path === path && l.changed) && "Changed since, so it isn't copied"}
            actions={
              <button type="button" aria-label={`Stop copying ${path}`} onClick={() => holdBack(path)}>
                Stop copying
              </button>
            }
          />
        ))}
      </div>
    </Panel>
  );
}

const parseTo = (body: unknown) => HeldTo.parse(body);

/** "a, b and c". */
const listed = (names: string[]) =>
  names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : (names[0] ?? "");

/** Where the file would go, said before it's copied. */
function Destinations({ to, outdated, waits }: HeldTo) {
  return (
    <>
      <p className="ms-dialog-text">
        {to.length
          ? `It's copied to ${listed(to)}, and to any machine you turn copying on for later.`
          : "No machine gets it yet. Machines you turn copying on for later will."}{" "}
        Linked Meatspaces never get it.
      </p>
      {outdated.length > 0 && (
        <p className="ms-dialog-text">
          {listed(outdated)} {outdated.length === 1 ? "gets it once its client is" : "get it once their clients are"}{" "}
          updated.
        </p>
      )}
      {waits && <p className="ms-dialog-text">It first waits for your OK on the Overview.</p>}
    </>
  );
}

/** Asks before a held file is copied: where it goes, and, only when asked, what's in it. */
function SendDialog({ path, onSent, onClose }: { path: string; onSent: () => void; onClose: () => void }) {
  const query = `?path=${encodeURIComponent(path)}`;
  const { list: where, error, refresh } = useList(`/api/sharing/held/to${query}`, parseTo);
  const [shown, setShown] = useState<HeldFile>();
  const [failed, setFailed] = useState<string>();
  const show = () => {
    setFailed(undefined);
    api(`/api/sharing/held${query}`)
      .then(async (res) => setShown(HeldFile.parse(await res.json())))
      .catch((e) => setFailed(errorText(e)));
  };
  const send = () => {
    if (!shown) return;
    postJson("/api/sharing/held", { path, hash: shown.hash }).then(
      () => {
        onSent();
        onClose();
      },
      (e) => {
        // What was shown may not be what's there any more.
        setShown(undefined);
        setFailed(errorText(e));
      },
    );
  };
  return (
    <Dialog
      title="Copy this file anyway?"
      primary="Copy anyway"
      primaryDisabled={!shown || !where}
      onPrimary={send}
      onClose={onClose}
    >
      <p className="ms-dialog-text">
        <code>{path}</code> is held back because its name suggests it holds a secret. Show it, and copy it only if
        there's no secret in it. If it changes, it's held back again.
      </p>
      {where && <Destinations {...where} />}
      {error && <ErrorState message={error} onRetry={refresh} />}
      {!where && !error && <LoadingState />}
      {failed && <ErrorState message={failed} />}
      {!shown && (
        <button type="button" className="ms-share-show" onClick={show}>
          Show file
        </button>
      )}
      {shown &&
        (shown.text === undefined ? (
          <p className="ms-dialog-text">
            It isn't text, so it can't be shown, and is copied unseen. Copy it only if you know what's in it.
          </p>
        ) : (
          <pre className="ms-share-code">{written(shown.text)}</pre>
        ))}
    </Dialog>
  );
}
