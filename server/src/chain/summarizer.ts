import { spawn } from "node:child_process";
import { setPriority } from "node:os";
import type { AgentCliId, SummarizerSettings } from "@meatspace/shared";
import { editSettings, loadSettings, type Settings } from "../settings";

/** Writes text from a prompt: a branch summary or a briefing. Rejects with a SummarizerError if it can't. */
export type Summarizer = (prompt: string) => Promise<string>;

export class SummarizerError extends Error {}

/** The command a run is, as `<command...> --model <model>`. */
export type Run = { command: string[]; model: string; env?: NodeJS.ProcessEnv };

/**
 * A summarizer that runs the configured command (by default headless `claude -p` on the user's
 * subscription) with the prompt on stdin, taking stdout as the text. It runs in `cwd`, an empty
 * folder of our own, so no project's CLAUDE.md is picked up. `settings` are read for each run, so
 * a change in Admin applies to the next one: at most `concurrency` run at once; the rest wait.
 */
export function commandSummarizer(
  settings: () => Settings["summaries"],
  cwd: string,
  backend: (settings: Settings["summaries"]) => Promise<Run> = async (s) => s,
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
  const run = (prompt: string, { command, model, env }: Run, timeoutSeconds: number) =>
    new Promise<string>((resolve, reject) => {
      const [bin, ...args] = command as [string, ...string[]];
      const child = spawn(bin, [...args, "--model", model], { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
      // Lower CPU priority than the server and agents, but not the lowest: at 19 a busy Pi starved it past the timeout.
      try {
        if (child.pid) setPriority(child.pid, 10);
      } catch {}
      let out = "";
      let err = "";
      const timer = setTimeout(() => child.kill("SIGKILL"), timeoutSeconds * 1000);
      child.stdout.on("data", (d: Buffer) => {
        out += d;
      });
      child.stderr.on("data", (d: Buffer) => {
        err += d;
      });
      child.on("error", (e) => {
        clearTimeout(timer);
        reject(new SummarizerError(`can't run ${bin}: ${e.message}`));
      });
      child.on("close", (code, signal) => {
        clearTimeout(timer);
        const text = out.trim();
        if (signal)
          return reject(new SummarizerError(`${bin} was stopped (${signal}), after ${timeoutSeconds}s at most`));
        if (code !== 0) return reject(new SummarizerError(`${bin} exited with ${code}: ${err.trim().slice(-500)}`));
        if (!text) return reject(new SummarizerError(`${bin} wrote nothing`));
        resolve(text);
      });
      // A command that doesn't read its input mustn't fail the run.
      child.stdin.on("error", () => undefined);
      child.stdin.end(prompt);
    });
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
      return await run(prompt, how, now.timeoutSeconds);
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
