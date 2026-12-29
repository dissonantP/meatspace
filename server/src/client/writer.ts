import { execFile } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { Hono } from "hono";
import { codexExec } from "../agents/cli/codex-exec";
import { codexHome } from "../agents/cli/codex-home";
import { CLAUDE_WRITER_COMMAND, forJudging, onSubscription, RunError, runWriter } from "../background/run";
import {
  type Refusal,
  WRITER_BODY_BYTES,
  type WriteAnswer,
  WriteRequest,
  type WriterState,
} from "../machines/writer-api";
import { readCapped } from "./capped";

type Folders = Parameters<typeof codexHome>[0];

/**
 * The environment Claude writes in: the machine's, without what would have it send the chats to another address than
 * the subscription's. Meatspace's own machine keeps those, as its owner may go through a proxy of their own.
 */
const writerEnv = () => {
  const { ANTHROPIC_BASE_URL, ANTHROPIC_CUSTOM_HEADERS, ...env } = onSubscription(process.env);
  return env;
};

/** Why Claude here can't write on its subscription, if it can't. */
async function claudeRefusal(): Promise<Refusal | undefined> {
  const { stdout, missing } = await claudeStatus();
  if (missing) return "not-found";
  let status: { loggedIn?: unknown; authMethod?: unknown; apiProvider?: unknown };
  try {
    status = JSON.parse(stdout);
  } catch {
    return "not-logged-in";
  }
  if (status.loggedIn !== true) return "not-logged-in";
  const { authMethod, apiProvider = "firstParty" } = status;
  const subscription = authMethod === "claude.ai" || authMethod === "oauth_token";
  return subscription && apiProvider === "firstParty" ? undefined : "api-key";
}

/** `claude auth status`, which says so on stdout also when it exits with a failure. */
const claudeStatus = () =>
  promisify(execFile)("claude", ["auth", "status"], { env: writerEnv(), timeout: 60_000 }).then(
    ({ stdout }) => ({ stdout, missing: false }),
    (e: { code?: unknown; stdout?: string }) => ({ stdout: e.stdout ?? "", missing: e.code === "ENOENT" }),
  );

/** How long a look at Claude's login counts: each starts Claude's program, which is large. */
const LOOKED_FOR_MS = 60_000;

/**
 * `/writer` (see ../machines/writer-api.ts). `dir` is the client's own folder; Claude runs in an empty one there, so
 * that no project's instructions are picked up.
 */
export function writerRoutes(dir: string, codexFolders: () => Folders) {
  let looked: { at: number; refusal: ReturnType<typeof claudeRefusal> } | undefined;
  const refusal = () => {
    if (!looked || Date.now() - looked.at > LOOKED_FOR_MS) looked = { at: Date.now(), refusal: claudeRefusal() };
    return looked.refusal;
  };

  /**
   * Codex with a folder of its own for this: the one its agents have is written for each of them, and holds which
   * folders they don't trust.
   */
  const codex = () =>
    Promise.resolve()
      .then(() => codexExec(codexHome({ ...codexFolders(), dir: join(dir, "writer-codex") }, process.env)))
      .catch((e: Error) => {
        console.error("codex can't write:", e.message);
        return undefined;
      });

  async function state(): Promise<WriterState> {
    const why = await refusal();
    const ready = [...(why ? [] : ["claude" as const]), ...((await codex()) ? ["codex" as const] : [])];
    return { ready, ...(why && { why }) };
  }

  async function write({ cli, model, prompt, judging, timeoutSeconds }: WriteRequest, signal: AbortSignal) {
    const cwd = join(dir, "writer");
    mkdirSync(cwd, { recursive: true, mode: 0o700 });
    const claude = judging ? forJudging(CLAUDE_WRITER_COMMAND) : CLAUDE_WRITER_COMMAND;
    let how: { command: string[]; env: NodeJS.ProcessEnv } = { command: claude, env: writerEnv() };
    if (cli === "codex") {
      const found = await codex();
      if (!found) return { unavailable: "not-logged-in" } satisfies WriteAnswer;
      how = found;
    } else {
      const why = await refusal();
      if (why) {
        looked = undefined;
        return { unavailable: why } satisfies WriteAnswer;
      }
    }
    try {
      const command = [...how.command, "--model", model];
      return { text: await runWriter(command, prompt, { cwd, env: how.env, timeoutSeconds, signal }) };
    } catch (e) {
      if (!(e instanceof RunError)) throw e;
      looked = undefined;
      return (e.why === "not-found" ? { unavailable: e.why } : { failed: e.why }) satisfies WriteAnswer;
    }
  }

  return new Hono()
    .get("/", async (c) => c.json(await state()))
    .post("/", async (c) => {
      const body = await readCapped(c.req.raw, WRITER_BODY_BYTES);
      if (body === undefined) return c.json({ error: "that's too big" }, 413);
      return c.json(await write(WriteRequest.parse(JSON.parse(body)), c.req.raw.signal));
    });
}
