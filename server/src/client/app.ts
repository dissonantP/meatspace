import { arch, homedir, platform, release } from "node:os";
import { join } from "node:path";
import {
  type ClientStatus,
  type CodexInfo,
  OwnFilesRequest,
  SHARED_LIMITS,
  type SharedResult,
  SharedSet,
} from "@meatspace/shared";
import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import type { ZodType } from "zod";
import { codexSetup } from "../agents/cli/codex";
import { type CodexSetup, codexInfo, thisMachine } from "../agents/cli/codex-machine";
import { claudeAccounts } from "../claude-accounts/here";
import { HOLDER } from "../machines/holder-api";
import type { MachineRecords } from "../machines/work-api";
import { LoadMonitor } from "../system/load";
import { loadReader } from "../system/read";
import { ClaudeSession, CodexSession } from "./agent-rules";
import { type AgentStarters, agentRoutes } from "./agents";
import { attachmentRoutes, attachmentsFolder } from "./attachments";
import { readCapped } from "./capped";
import { claudeLoginRoutes } from "./claude-login";
import { type Commands, commandRoutes } from "./commands";
import { type ClientConfig, loadClientConfig } from "./config";
import { type HeldAgents, heldRoutes } from "./held-agents";
import { checkHooks } from "./hook-check";
import { meatspaceFolder } from "./local-meatspace";
import { recordsHere } from "./records";
import { RELEASE } from "./release";
import { applyShared, ownFiles } from "./shared-instructions";
import { type ClientSites, sitesRoutes } from "./sites";
import { type Terminals, terminalRoutes } from "./terminals";
import { workRoutes } from "./work";
import { writerRoutes } from "./writer";

/** The set in base64 and JSON, at its largest, with room to spare. */
export const SHARED_BODY_BYTES = 2 * SHARED_LIMITS.total;

/** As withBody, reading no more than `max` bytes. */
const cappedBody = <T>(schema: ZodType<T>, max: number) =>
  Object.assign(
    createMiddleware<{ Variables: { body: T } }>(async (c, next) => {
      const text = await readCapped(c.req.raw, max);
      if (text === undefined) return c.json({ error: "that's too big" }, 413);
      c.set("body", schema.parse(JSON.parse(text)));
      await next();
    }),
    { bodySchema: schema },
  );

/** One for the client's whole run: CPU use is measured from one read to the next. */
const monitor = new LoadMonitor();

/** What the client runs here, for the task manager. */
const running =
  ({ known }: HeldAgents, terminals: Terminals) =>
  async () => ({
    pids: [process.pid, known.pid],
    terminals: terminals.processes(),
    sessionIds: [...known.sessions],
  });

/** Everything the server can ask of this machine. A request that isn't here is a 404. */
export const clientApp = (
  config: ClientConfig,
  {
    held,
    terminals,
    commands,
    records,
    sites,
    dir,
  }: {
    held: HeldAgents;
    terminals: Terminals;
    commands: Commands;
    records: MachineRecords & { accountChanged?(): void };
    sites: ClientSites;
    dir: string;
  },
) =>
  new Hono()
    .get("/status", async (c) => {
      // It's only said that one runs here: nothing links to it through the client.
      const meatspace = meatspaceFolder(config.meatspace) && ("unreachable" as const);
      return c.json({
        release: RELEASE,
        platform: `${platform()} ${release()} ${arch()}`,
        folders: config.folders,
        terminals: config.terminals,
        loosestMode: config.loosestMode,
        sharedInstructions: config.sharedInstructions,
        sharedCode: config.sharedCode,
        claudeAccounts: config.claudeAccounts,
        borrowsClaude: claudeAccounts().borrows(),
        holdsAgents: true,
        writes: true,
        showsOwn: true,
        ...(meatspace && { meatspace }),
      } satisfies ClientStatus);
    })
    .put("/instructions", cappedBody(SharedSet, SHARED_BODY_BYTES), async (c) => {
      // As it is now: its owner may have just turned it off, and `config` is looked at only now and then.
      const now = loadClientConfig(dir);
      if (!now?.sharedInstructions) return c.json({ error: "this machine doesn't share instructions" }, 403);
      const claudeDir = claudeFolder();
      const result = applyShared(c.var.body, { claudeDir, dir, code: now.sharedCode });
      const hooks = now.sharedCode ? await checkHooks(claudeDir, dir, c.var.body, result) : [];
      return c.json({ ...result, hooks } satisfies SharedResult);
    })
    .post("/instructions/own", cappedBody(OwnFilesRequest, SHARED_BODY_BYTES), (c) => {
      const now = loadClientConfig(dir);
      if (!now?.sharedInstructions) return c.json({ error: "this machine doesn't share instructions" }, 403);
      return c.json(ownFiles(c.var.body.paths, { claudeDir: claudeFolder(), dir, code: now.sharedCode }));
    })
    .route(
      "/claude-login",
      claudeLoginRoutes(dir, () => records.accountChanged?.()),
    )
    .get("/system", async (c) => {
      const read = loadReader(monitor, running(held, terminals));
      return c.json(await read(c.req.query("programs") !== undefined));
    })
    .get("/codex", (c) => c.json(codexInfo(claudeFolder()) satisfies CodexInfo))
    .route("/agents", agentRoutes(held))
    .route(
      "/writer",
      writerRoutes(dir, () => ({ dir: codexHome(dir), claudeDir: claudeFolder(), attachments: attachmentsFolder() })),
    )
    .route(HOLDER, heldRoutes(held))
    .route("/terminals", terminalRoutes(terminals, config))
    .route("/commands", commandRoutes(commands, config, dir))
    .route("/attachments", attachmentRoutes(attachmentsFolder()))
    .route("/sites", sitesRoutes(sites))
    .route(
      "/work",
      workRoutes(config.folders, attachmentsFolder(), records, config.claudeAccounts, () =>
        meatspaceFolder(config.meatspace),
      ),
    );

/** Claude Code's own folder here, whose CLAUDE.md and skills Codex follows too. */
export const claudeFolder = () => process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude");

const codexHome = (dir: string) => join(dir, "codex-home");

const limits = (config: () => ClientConfig) => ({
  folders: () => config().folders,
  loosestMode: () => config().loosestMode,
});

/** What the agent CLIs keep here. `dir` is the client's own folder. */
export const clientRecords = (config: () => ClientConfig, dir: string) =>
  recordsHere({
    folders: () => config().folders,
    projectsDir: join(claudeFolder(), "projects"),
    codexHome: codexHome(dir),
    dir,
  });

/** The agent CLIs this client can run, each with its own pinned adapter and this machine's own login. `dir` is the client's own folder. */
export const agentStarters = (config: () => ClientConfig, dir: string): AgentStarters => {
  const codexFolders = () => ({ dir: codexHome(dir), claudeDir: claudeFolder(), attachments: attachmentsFolder() });
  return {
    claude: {
      rules: { ...limits(config), session: ClaudeSession, prepare: withAttachments },
    },
    codex: {
      env: (packages) => codexSetup(codexFolders(), packages),
      rules: {
        ...limits(config),
        session: CodexSession,
        prepare: ({ _meta, ...params }) => {
          const { meatspace } = _meta as { meatspace: CodexSetup };
          const here = thisMachine({ claudeDir: claudeFolder(), home: codexHome(dir), dir: join(dir, "codex") });
          return { ...params, ...here.session(String(params.cwd), meatspace).params };
        },
      },
    },
  };
};

/** Lets a Claude session read the files attached to its messages without asking, as on the server's own machine. */
function withAttachments(params: Record<string, unknown>) {
  const { claudeCode } = params._meta as { claudeCode: { options: object } };
  const options = { ...claudeCode.options, additionalDirectories: [attachmentsFolder()] };
  return { ...params, _meta: { claudeCode: { options } } };
}
