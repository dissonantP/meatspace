import { InstructionFile } from "@meatspace/shared";
import { api, putJson } from "../api";
import { instructionUrl } from "../instructionFile";
import { useAutosavedFile } from "../ui/autosave";
import { ReloadButton, SaveStatus } from "../ui/SaveStatus";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { Panel } from "./Panel";

const URL = instructionUrl("global");

const load = async () => InstructionFile.parse(await (await api(URL)).json());
const save = async (body: string, file: InstructionFile) =>
  InstructionFile.parse(await (await putJson(URL, { body }, { "if-match": file.version })).json());
const toDraft = (f: InstructionFile) => f.body;

/** The global CLAUDE.md as plain text, saved as you edit it. */
export function ClaudeMd({ folder }: { folder?: string }) {
  const { draft, setDraft, loadError, state, reload } = useAutosavedFile({ load, save, toDraft });
  return (
    <Panel
      title="CLAUDE.md"
      about="Agents on Meatspace's machine, and on machines you share it with, read this when they start."
      path={folder && `${folder}/CLAUDE.md`}
      aside={draft !== undefined && <SaveStatus state={state} action={<ReloadButton onClick={reload} />} />}
    >
      {loadError ? (
        <ErrorState message={loadError} onRetry={reload} />
      ) : draft === undefined ? (
        <LoadingState />
      ) : (
        <textarea
          className="ms-mono ms-claude-md"
          aria-label="CLAUDE.md"
          rows={12}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
      )}
    </Panel>
  );
}
