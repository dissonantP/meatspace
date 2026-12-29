import { spawn } from "node:child_process";
import { setPriority } from "node:os";

// Running an agent CLI headless to write one text, on whichever machine this is: the server's own background work, and
// the same work a client does for it (../client/writer.ts).

/**
 * In place of Claude Code's own system prompt, which changes with its versions and has had the writer answer that it
 * couldn't, having no tools to read with.
 */
const WRITER_SYSTEM_PROMPT =
  "You write texts that a program saves and shows, such as summaries of logs. The user's message has everything you need: instructions, then the material, such as a log, as text. Parts marked as left out are normal: write from what is there. Your reply is the text itself, in the form the instructions ask for.";

/** Claude as it writes: the prompt on stdin, the text on stdout, with no tool, MCP server, skill or setting. */
export const CLAUDE_WRITER_COMMAND = [
  "claude",
  "-p",
  "--system-prompt",
  WRITER_SYSTEM_PROMPT,
  "--no-session-persistence",
  "--tools",
  "",
  "--strict-mcp-config",
  "--disable-slash-commands",
  "--setting-sources",
  "",
];

/**
 * For the other kind of run: judging a reply (../spaces/needs-you.ts). Told that it writes texts, the model answered "no"
 * to most replies that plainly asked the user for something.
 */
const JUDGE_SYSTEM_PROMPT =
  "You judge a text for a program. The user's message has a question about it and the text itself. Answer exactly in the form it asks for, and nothing else.";

/** `command` judging rather than writing. One the user set themselves stays as it is. */
export const forJudging = (command: string[]) =>
  command.map((part) => (part === WRITER_SYSTEM_PROMPT ? JUDGE_SYSTEM_PROMPT : part));

/** What would have Claude run on something else than its own login: an API key, or another provider's account. */
const NOT_SUBSCRIPTION = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
  "CLAUDE_CODE_USE_FOUNDRY",
];

export const onSubscription = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv =>
  Object.fromEntries(Object.entries(env).filter(([name]) => !NOT_SUBSCRIPTION.includes(name)));

export class RunError extends Error {
  constructor(
    readonly why: "not-found" | "stopped" | "exit" | "empty",
    message: string,
  ) {
    super(message);
  }
}

type How = { cwd: string; env?: NodeJS.ProcessEnv | undefined; timeoutSeconds: number; signal?: AbortSignal };

/** Runs `command` with `prompt` on stdin and gives its stdout. Rejects with a RunError. */
export function runWriter(command: string[], prompt: string, { cwd, env, timeoutSeconds, signal }: How) {
  const [bin, ...args] = command as [string, ...string[]];
  return new Promise<string>((resolve, reject) => {
    const child = spawn(bin, args, { cwd, env: onSubscription(env ?? process.env), stdio: ["pipe", "pipe", "pipe"] });
    // Lower CPU priority than the server and agents, but not the lowest: at 19 a busy Pi starved it past the timeout.
    try {
      if (child.pid) setPriority(child.pid, 10);
    } catch {}
    let out = "";
    let err = "";
    const stop = () => child.kill("SIGKILL");
    const timer = setTimeout(stop, timeoutSeconds * 1000);
    signal?.addEventListener("abort", stop, { once: true });
    if (signal?.aborted) stop();
    const fail = (why: RunError["why"], message: string) => reject(new RunError(why, message));
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
    };
    child.stdout.on("data", (d: Buffer) => {
      out += d;
    });
    child.stderr.on("data", (d: Buffer) => {
      err += d;
    });
    child.on("error", (e) => {
      done();
      fail("not-found", `can't run ${bin}: ${e.message}`);
    });
    child.on("close", (code, killed) => {
      done();
      const text = out.trim();
      if (killed) return fail("stopped", `${bin} was stopped (${killed}), after ${timeoutSeconds}s at most`);
      if (code !== 0) return fail("exit", `${bin} exited with ${code}: ${err.trim().slice(-500)}`);
      if (!text) return fail("empty", `${bin} wrote nothing`);
      resolve(text);
    });
    // A command that doesn't read its input mustn't fail the run.
    child.stdin.on("error", () => undefined);
    child.stdin.end(prompt);
  });
}
