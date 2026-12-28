import { type SharedItem, SharedItemContent } from "@meatspace/shared";
import { useState } from "react";
import { errorText, postJson } from "../api";
import { Dialog } from "../ui/Dialog";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { useList } from "../useList";
import { type DiffLine, diffRuns, lineDiff } from "./lineDiff";
import { typeName } from "./sharing";
import "./sharing.css";

const parse = (body: unknown) => SharedItemContent.parse(body);

/** Events whose hooks can answer for the user. */
const ANSWERS = ["PreToolUse", "PermissionRequest"];

/** Characters that don't show, or turn the line around: written out, so nothing is approved unseen. */
const UNSEEN = /[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;
const written = (c: string) => `<U+${c.charCodeAt(0).toString(16).toUpperCase()}>`;

type Props = { item: SharedItem; machines: string[]; onClose: () => void };

/** What waits, as it is and against what was approved, to approve or leave waiting. */
export function ReviewDialog({ item, machines, onClose }: Props) {
  const { list: content, error, refresh } = useList(`/api/sharing/item?id=${encodeURIComponent(item.id)}`, parse);
  const [failed, setFailed] = useState<string>();
  const approve = () => {
    if (!content) return;
    setFailed(undefined);
    postJson("/api/sharing/approve", { id: item.id, hash: content.hash }).then(onClose, (e) => {
      setFailed(errorText(e));
      void refresh();
    });
  };
  const answers = content?.events?.filter((e) => ANSWERS.includes(e)) ?? [];
  return (
    <Dialog
      title={`${typeName(item.type)} ${item.name}: ${item.waiting}`}
      primary={item.waiting === "removed" ? "Approve removal" : "Approve"}
      primaryDisabled={!content || !!content.why}
      onPrimary={approve}
      onClose={onClose}
    >
      <p className="ms-dialog-text">
        {item.waiting === "removed"
          ? "The other machines keep it until you approve."
          : `Once approved, it goes to ${machines.filter((m) => !item.off.includes(m)).join(", ") || "no machine"}.`}
      </p>
      {content?.events && <p className="ms-dialog-text">Events: {content.events.join(", ")}</p>}
      {answers.length > 0 && (
        <p className="ms-dialog-text ms-share-bad">A hook on {answers.join(" or ")} can allow things without asking.</p>
      )}
      {content?.why && <ErrorState message={`The machines won't take it: ${content.why}`} />}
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

function FileDiff({ path, now, approved, executable }: SharedItemContent["files"][number]) {
  const state = approved === undefined ? "new" : now === undefined ? "removed" : now === approved ? "same" : "changed";
  const all = (text: string, mark: DiffLine["mark"]) => text.split("\n").map((line) => ({ mark, text: line }));
  const [is, was] = [readable(path, now), readable(path, approved)];
  const lines = was === undefined ? all(is ?? "", "+") : is === undefined ? all(was, "-") : lineDiff(was, is);
  return (
    <details className="ms-share-file" open={state !== "same"}>
      <summary>
        <code>{path}</code> · {state}
        {executable && ", executable"}
      </summary>
      <pre>
        {state === "same"
          ? lines.map((line, i) => <Line key={i.toString()} {...line} />)
          : diffRuns(lines).map((run) =>
              run.folded ? (
                <details key={run.from}>
                  <summary>{run.lines.length} unchanged lines</summary>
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
  <span
    className={mark === "+" ? "ins" : mark === "-" ? "del" : undefined}
  >{`${mark} ${text.replace(UNSEEN, written)}\n`}</span>
);
