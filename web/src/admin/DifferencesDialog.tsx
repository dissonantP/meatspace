import { Differences, type DifferencesRequest } from "@meatspace/shared";
import { useCallback, useEffect, useState } from "react";
import { errorText, postJson } from "../api";
import { CommandFailed, useMachineCommand } from "../overview/TurnOn";
import { namesIn } from "../overview/UseShared";
import { Dialog } from "../ui/Dialog";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { when } from "../ui/time";
import { AskAgent } from "./AskAgent";
import { FileDiff } from "./ReviewDialog";
import "./sharing.css";

type Props = {
  machine: string;
  of: DifferencesRequest["of"];
  /** The files the server may ask to have replaced, and every file kept where some take the command there. */
  take: string[];
  all: string[];
  /** Taking the shared version is only lifting the user's choice to keep the machine's. */
  lift?: (() => Promise<unknown>) | undefined;
  keep: () => Promise<unknown>;
  onClose: () => void;
};

const parseFiles = (answer: unknown) => Differences.parse(answer);

/** The files that differ, read once, and again when asked. */
function useDifferences(body: DifferencesRequest) {
  const [state, setState] = useState<{ value?: Differences; error?: string }>({});
  const key = JSON.stringify(body);
  const ask = useCallback(() => {
    setState({});
    return postJson("/api/sharing/differences", JSON.parse(key))
      .then(async (res) => setState({ value: parseFiles(await res.json()) }))
      .catch((e) => setState({ error: errorText(e) }));
  }, [key]);
  useEffect(() => void ask(), [ask]);
  return { ...state, ask };
}

/** Which side changed last, where both times are known. */
function newer(machine: string, own?: string, shared?: string) {
  if (!own || !shared) return [own && `${machine}'s changed ${when(own)}`, shared && `yours ${when(shared)}`].join("");
  const theirs = { whose: `${machine}'s`, at: own };
  const yours = { whose: "yours", at: shared };
  const [last, first] = Date.parse(own) > Date.parse(shared) ? [theirs, yours] : [yours, theirs];
  return `${last.whose} is newer (${when(last.at)}), ${first.whose} ${when(first.at)}`;
}

/** A machine's own files against the shared ones, with the choice between them, and an agent's reading on request. */
export function DifferencesDialog({ machine, of, take, all, lift, keep, onClose }: Props) {
  const body = { machine, of };
  const found = useDifferences(body);
  const command = useMachineCommand(machine, () => undefined);
  const [failed, setFailed] = useState<string>();
  const close = (request: Promise<unknown>) => request.then(onClose, (e) => setFailed(errorText(e)));
  const takeShared = async () => {
    setFailed(undefined);
    if (lift) return close(lift());
    const done = await (all.length ? command.run("take-all") : command.run("take", { paths: take }));
    if (done) onClose();
  };
  const files = found.value?.files;
  return (
    <Dialog
      title={`How ${machine}'s version differs`}
      primary={command.running ? "Replacing…" : "Use shared version"}
      primaryDisabled={command.running || (!lift && !take.length && !all.length)}
      onPrimary={() => void takeShared()}
      onClose={onClose}
      footer={
        <button type="button" disabled={command.running} onClick={() => void close(keep())}>
          Keep its own
        </button>
      }
    >
      <p className="ms-dialog-text ms-share-keys">
        <span className="del">- {machine}'s own</span>
        <span className="ins">+ yours, shared</span>
      </p>
      {all.length > 0 && !lift && (
        <p className="ms-dialog-text">
          Use shared version replaces all of {machine}'s own versions of {namesIn(all).join(", ")}, with a backup of
          each there. Some include programs, so your shared programs will run on {machine}.
        </p>
      )}
      {!!files?.length && (
        <AskAgent
          label="Quick review by an agent"
          heading="Agent's review"
          url="/api/sharing/differences/review"
          body={body}
        />
      )}
      {found.error && <ErrorState message={found.error} onRetry={found.ask} />}
      {failed && <ErrorState message={failed} />}
      {command.failed && <CommandFailed machine={machine} failed={command.failed} />}
      {!files && !found.error && <LoadingState />}
      {files?.length === 0 && <p className="ms-dialog-text">{machine} has nothing to show for these.</p>}
      {files?.map((file) =>
        file.why ? (
          <p key={file.path} className="ms-dialog-text">
            <code>{file.path}</code> · differs, but {file.why}
          </p>
        ) : (
          <FileDiff
            key={file.path}
            path={file.path}
            approved={file.own ?? ""}
            now={file.shared ?? ""}
            about={newer(machine, file.ownModified, file.sharedModified)}
            sided
          />
        ),
      )}
    </Dialog>
  );
}
