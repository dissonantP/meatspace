import type { AgentCliId, SummarizerSettings } from "@meatspace/shared";
import { runWriter } from "../background/run";
import { editSettings, loadSettings, type Settings } from "../settings";

/** Writes text from a prompt: a branch summary or a briefing. Rejects with a SummarizerError if it can't. */
export type Summarizer = (prompt: string) => Promise<string>;

export class SummarizerError extends Error {}

/** The command a run is, as `<command...> --model <model>`. */
export type Run = { command: string[]; model: string; env?: NodeJS.ProcessEnv };

/** Or what writes it some other way, such as another machine (see ../background). */
export type Writer = (prompt: string, timeoutSeconds: number) => Promise<string>;

/**
 * A summarizer that runs the configured command (by default headless `claude -p` on the user's
 * subscription) with the prompt on stdin, taking stdout as the text. It runs in `cwd`, an empty
 * folder of our own, so no project's CLAUDE.md is picked up. `settings` are read for each run, so
 * a change in Admin applies to the next one: at most `concurrency` run at once; the rest wait.
 */
export function commandSummarizer(
  settings: () => Settings["summaries"],
  cwd: string,
  backend: (settings: Settings["summaries"]) => Promise<Run | Writer> = async (s) => s,
): Summarizer {
  let active = 0;
  const waiting: (() => void)[] = [];
  /** Starts waiting runs while there's room. */
  const pump = () => {
    while (waiting.length && active < settings().concurrency) {
      active++;
      waiting.shift()?.();
    }
  };
  return async (prompt) => {
    await new Promise<void>((started) => {
      waiting.push(started);
      pump();
    });
    try {
      const now = settings();
      const how = await backend(now).catch((e: Error) => {
        throw new SummarizerError(e.message);
      });
      if (typeof how === "function") return await how(prompt, now.timeoutSeconds);
      const { command, model, env } = how;
      const options = { cwd, env, timeoutSeconds: now.timeoutSeconds };
      return await runWriter([...command, "--model", model], prompt, options).catch((e: Error) => {
        throw new SummarizerError(e.message);
      });
    } finally {
      active--;
      pump();
    }
  };
}

/** The summarizer's settings, in settings.json's `summaries`; read from the file on every call. */
export class SummarizerSetting {
  constructor(
    private readonly configDir: string,
    /** Which CLI runs, given the one chosen (see agents/clis.ts's backgroundCli). */
    private readonly cliFor: (chosen: AgentCliId | undefined) => Promise<AgentCliId> = async (c) => c ?? "claude",
  ) {}

  /** All of `summaries`, as the summarizer runs with them. */
  all(): Settings["summaries"] {
    return loadSettings(this.configDir).summaries;
  }

  /** Picks the machine that does the work; none is Meatspace's own. */
  pick(host: string | undefined) {
    editSettings(this.configDir, (raw) => {
      const { host: _, ...rest } = (raw.summaries ?? {}) as Record<string, unknown>;
      raw.summaries = { ...rest, ...(host && { host }) };
    });
  }

  /** The CLI a run takes now, and its model. */
  async current(s = this.all()): Promise<{ cli: AgentCliId; model: string }> {
    const cli = await this.cliFor(s.cli);
    return { cli, model: cli === "codex" ? s.codexModel : s.model };
  }

  async get(): Promise<SummarizerSettings> {
    const s = this.all();
    const { model, codexModel, timeoutSeconds, concurrency } = s;
    return { cli: (await this.current(s)).cli, model, codexModel, timeoutSeconds, concurrency };
  }

  /** Sets them, keeping the rest of `summaries` (its command, say) as written; the next run uses them. */
  set(change: SummarizerSettings): Promise<SummarizerSettings> {
    editSettings(this.configDir, (raw) => {
      raw.summaries = { ...(raw.summaries as object | undefined), ...change };
    });
    return this.get();
  }
}
