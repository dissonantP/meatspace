import { type SharedItem, SharedItemContent, type TakenItem } from "@meatspace/shared";
import { useState } from "react";
import { errorText, postJson } from "../api";
import { Dialog } from "../ui/Dialog";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { useList } from "../useList";
import { type DiffLine, diffRuns, lineDiff } from "./lineDiff";
import { typeName } from "./sharing";
import { approveTaken, takenUrl } from "./taking";
import "./sharing.css";

const parse = (body: unknown) => SharedItemContent.parse(body);

/** Events whose hooks can answer for the user. */
const ANSWERS = ["PreToolUse", "PermissionRequest"];

/** Characters that don't show, or turn the line around: written out, so nothing is approved unseen. */
const UNSEEN = /[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;
const code = (c: string) => `<U+${c.charCodeAt(0).toString(16).toUpperCase()}>`;
export const written = (text: string) => text.replace(UNSEEN, code);

type Props = { item: SharedItem; machines: string[]; onClose: () => void };

/** What waits to go to the other machines, as it is and against what was approved, to approve or leave waiting. */
export function ReviewDialog({ item, machines, onClose }: Props) {
  return (
    <ContentDialog
      title={`${typeName(item.type)} ${item.name}: ${item.waiting}`}
      url={`/api/sharing/item?id=${encodeURIComponent(item.id)}`}
      approve={(hash) => postJson("/api/sharing/approve", { id: item.id, hash })}
      removal={item.waiting === "removed"}
      note={
        item.waiting === "removed"
          ? "The other machines keep it until you approve."
          : `Once approved, it goes to ${machines.filter((m) => !item.off.includes(m)).join(", ") || "no machine"}.`
      }
      onClose={onClose}
    />
  );
}

/** What it waits as, in a title or by its name. */
export const waits = ({ waiting, replaces }: Pick<TakenItem, "waiting" | "replaces">) =>
  replaces ? "replaces yours" : waiting;

type TakenProps = {
  item: Pick<TakenItem, "id" | "type" | "name" | "waiting" | "replaces">;
  /** The linked Meatspace it's from, by name. */
  link: string;
  onClose: () => void;
};

/** What a linked Meatspace has, against what's here, to approve or leave waiting. */
export function TakenDialog({ item, link, onClose }: TakenProps) {
  const removal = item.waiting === "removed";
  return (
    <ContentDialog
      title={`${typeName(item.type)} ${item.name}: ${waits(item)}`}
      url={takenUrl(item.id)}
      approve={(hash) => approveTaken(item.id, hash)}
      removal={removal}
      replaces={item.replaces}
      note={removal ? `${link} no longer has it. It stays here until you approve.` : `From ${link}`}
      onClose={onClose}
    />
  );
}

type ContentProps = {
  title: string;
  /** Where its files are read from. */
  url: string;
  approve: (hash: string) => Promise<unknown>;
  removal: boolean;
  replaces?: boolean | undefined;
  note: string;
  onClose: () => void;
};

/** An item's files against what's there now, to approve or leave. */
function ContentDialog({ title, url, approve: send, removal, replaces, note, onClose }: ContentProps) {
  const { list: content, error, refresh } = useList(url, parse);
  const [failed, setFailed] = useState<string>();
  const approve = () => {
    if (!content) return;
    setFailed(undefined);
    send(content.hash).then(onClose, (e) => {
      setFailed(errorText(e));
      void refresh();
    });
  };
  const answers = content?.events?.filter((e) => ANSWERS.includes(e)) ?? [];
  return (
    <Dialog
      title={title}
      primary={removal ? "Approve removal" : replaces ? "Replace" : "Approve"}
      primaryDisabled={!content || !!content.why}
      onPrimary={approve}
      onClose={onClose}
    >
      <p className="ms-dialog-text">{note}</p>
      {content?.events && <p className="ms-dialog-text">Events: {content.events.join(", ")}</p>}
      {answers.length > 0 && (
        <p className="ms-dialog-text ms-share-bad">A hook on {answers.join(" or ")} can allow things without asking.</p>
      )}
      {content?.why && <ErrorState message={`It won't be taken as it is: ${content.why}`} />}
      {error && <ErrorState message={error} onRetry={refresh} />}
      {failed && <ErrorState message={failed} />}
      {!content && !error && <LoadingState />}
      {content?.files.map((file) => (
        <FileDiff key={file.path} {...file} />
      ))}
    </Dialog>
  );
}

/** JSON laid out, so that what's in it can be read and compared; what's sent stays as it is. */
function readable(path: string, text: string | undefined) {
  if (text === undefined || !path.endsWith(".json")) return text;
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

/** `sided`: two machines' versions, not one before and after, so "changed" says nothing. */
type FileProps = SharedItemContent["files"][number] & { about?: string; sided?: boolean };

export function FileDiff({ path, now, approved, executable, about, sided }: FileProps) {
  const state = approved === undefined ? "new" : now === undefined ? "removed" : now === approved ? "same" : "changed";
  const all = (text: string, mark: DiffLine["mark"]) => text.split("\n").map((line) => ({ mark, text: line }));
  const [is, was] = [readable(path, now), readable(path, approved)];
  const lines = was === undefined ? all(is ?? "", "+") : is === undefined ? all(was, "-") : lineDiff(was, is);
  return (
    <details className="ms-share-file" open={state !== "same"}>
      <summary>
        <code>{path}</code>
        {!(sided && state === "changed") && ` · ${state}`}
        {executable && ", executable"}
        {about && <span className="ms-row-detail"> · {about}</span>}
      </summary>
      <pre>
        {state === "same"
          ? lines.map((line, i) => <Line key={i.toString()} {...line} />)
          : diffRuns(lines).map((run) =>
              run.folded ? (
                <details key={run.from}>
                  <summary>
                    {run.lines.length === 1 ? "1 unchanged line" : `${run.lines.length} unchanged lines`}
                  </summary>
                  {run.lines.map((line, i) => (
                    <Line key={i.toString()} {...line} />
                  ))}
                </details>
              ) : (
                run.lines.map((line, i) => <Line key={`${run.from}-${i.toString()}`} {...line} />)
              ),
            )}
      </pre>
    </details>
  );
}

const Line = ({ mark, text }: DiffLine) => (
  <span className={mark === "+" ? "ins" : mark === "-" ? "del" : undefined}>{`${mark} ${written(text)}\n`}</span>
);
