import { arch, homedir, platform, release } from "node:os";
import { join } from "node:path";
import type { ClientStatus, CodexInfo } from "@meatspace/shared";
import { Hono } from "hono";
import { codexAdapterCommand } from "../agents/cli/codex";
import { type CodexSetup, codexInfo, thisMachine } from "../agents/cli/codex-machine";
import { adapterCommand } from "../agents/holder/adapters";
import type { MachineRecords } from "../machines/work-api";
import { ClaudeSession, CodexSession } from "./agent-rules";
import { type AgentStarters, type Agents, agentRoutes } from "./agents";
import { attachmentRoutes, attachmentsFolder } from "./attachments";
import type { ClientConfig } from "./config";
import { recordsHere } from "./records";
import { RELEASE } from "./release";
import { type ClientSites, sitesRoutes } from "./sites";
import { type Terminals, terminalRoutes } from "./terminals";
import { workRoutes } from "./work";

/** Everything the server can ask of this machine. A request that isn't here is a 404. */
export const clientApp = (
  config: ClientConfig,
  {
    agents,
    terminals,
    records,
    sites,
  }: { agents: Agents; terminals: Terminals; records: MachineRecords; sites: ClientSites },
) =>
  new Hono()
    .get("/status", (c) =>
      c.json({
        release: RELEASE,
        platform: `${platform()} ${release()} ${arch()}`,
        folders: config.folders,
        terminals: config.terminals,
        loosestMode: config.loosestMode,
      } satisfies ClientStatus),
    )
    .get("/codex", (c) => c.json(codexInfo(claudeFolder()) satisfies CodexInfo))
    .route("/agents", agentRoutes(agents))
    .route("/terminals", terminalRoutes(terminals, config))
    .route("/attachments", attachmentRoutes(attachmentsFolder()))
    .route("/sites", sitesRoutes(sites))
    .route("/work", workRoutes(config.folders, attachmentsFolder(), records));

/** Claude Code's own folder here, whose CLAUDE.md and skills Codex follows too. */
const claudeFolder = () => process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude");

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
export const agentStarters = (config: () => ClientConfig, dir: string): AgentStarters => ({
  claude: {
    command: () => adapterCommand("claude"),
    rules: { ...limits(config), session: ClaudeSession, prepare: withAttachments },
  },
  codex: {
    command: () =>
      codexAdapterCommand({ dir: codexHome(dir), claudeDir: claudeFolder(), attachments: attachmentsFolder() }),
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
});

/** Lets a Claude session read the files attached to its messages without asking, as on the server's own machine. */
function withAttachments(params: Record<string, unknown>) {
  const { claudeCode } = params._meta as { claudeCode: { options: object } };
  const options = { ...claudeCode.options, additionalDirectories: [attachmentsFolder()] };
  return { ...params, _meta: { claudeCode: { options } } };
}
