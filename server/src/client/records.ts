import { endedAmong } from "../agents/async-tasks";
import { backgroundCli } from "../agents/clis";
import { resolveRemoteFolder } from "../agents/hosts";
import { FolderError } from "../agents/registry";
import { readTranscript, startedIn, transcriptPath } from "../agents/transcripts";
import { readFinishedAgents, readSessionWork } from "../agents/workflows";
import type { MachineRecords } from "../machines/work-api";
import { CLAUDE_USAGE_COMMAND, readClaudeUsage } from "../usage/claude-usage";
import { readCodexUsage } from "../usage/codex-usage";
import { cachedUsage } from "../usage/routes";
import { codexSessionDirs, TokenUsage } from "../usage/space-usage";

type Options = {
  folders: () => readonly string[];
  /** Claude Code's `projects` folder. */
  projectsDir: string;
  /** The folder of the client's Codex. */
  codexHome: string;
  /** Where the CLIs are asked about their plans. */
  dir: string;
};

/**
 * What the agent CLIs keep on this machine, for the server. Of what a session said, only one started in an allowed
 * folder is read, and only what's asked for leaves the machine: never the transcript itself.
 */
export function recordsHere({ folders, projectsDir, codexHome, dir }: Options) {
  const claude = cachedUsage(() => readClaudeUsage(CLAUDE_USAGE_COMMAND, dir));
  const codex = cachedUsage(() => readCodexUsage(codexHome));
  const shown = backgroundCli();
  let accountSince: number | undefined;
  const tokens = new TokenUsage(
    projectsDir,
    claude,
    { dirs: codexSessionDirs(codexHome), weekly: codex, shown: async () => (await shown()) === "codex" },
    () => accountSince,
  );

  /** Whether the session has a transcript here and was started in an allowed folder: any other is as good as not there. */
  function has(id: string): boolean {
    const file = transcriptPath(projectsDir, id);
    const cwd = file && startedIn(file);
    if (!cwd) return false;
    try {
      // By its path alone: the folder may be gone by now.
      resolveRemoteFolder(cwd, folders());
      return true;
    } catch (e) {
      if (e instanceof FolderError) return false;
      throw e;
    }
  }

  const records: MachineRecords = {
    endedTasks: async (id, taskIds) => endedAmong(taskIds, has(id) ? readTranscript(projectsDir, id) : ""),
    sessionWork: async (id) => (has(id) ? readSessionWork(projectsDir, id) : { workflows: [], subagents: [] }),
    finishedAgents: async (id, run) => (has(id) ? readFinishedAgents(projectsDir, id, run) : []),
    planUsage: async (cli) => (cli === "codex" ? codex() : claude()),
    tokensUsed: async (ids) => tokens.of(ids),
  };
  return {
    ...records,
    /** Claude's account here was switched: its plan is read anew, and counted from now. */
    accountChanged() {
      claude.clear();
      accountSince = Date.now();
    },
  };
}
