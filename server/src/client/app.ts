import { arch, homedir, platform, release } from "node:os";
import { join } from "node:path";
import type { ClientStatus } from "@meatspace/shared";
import { Hono } from "hono";
import { codexAdapterCommand } from "../agents/cli/codex";
import { type CodexSetup, codexInfo, thisMachine } from "../agents/cli/codex-machine";
import { claudeAdapterCommand } from "../agents/runtime";
import { ClaudeSession, CodexSession } from "./agent-rules";
import { type AgentStarters, type Agents, agentRoutes } from "./agents";
import { attachmentRoutes, attachmentsFolder } from "./attachments";
import type { ClientConfig } from "./config";
import { type Terminals, terminalRoutes } from "./terminals";
import { workRoutes } from "./work";

/** Everything the server can ask of this machine. A request that isn't here is a 404. */
export const clientApp = (config: ClientConfig, agents: Agents, terminals: Terminals) =>
  new Hono()
    .get("/status", (c) =>
      c.json({
        platform: `${platform()} ${release()} ${arch()}`,
        folders: config.folders,
        terminals: config.terminals,
        codex: codexInfo(claudeFolder()),
      } satisfies ClientStatus),
    )
    .route("/agents", agentRoutes(agents))
    .route("/terminals", terminalRoutes(terminals, config))
    .route("/attachments", attachmentRoutes(attachmentsFolder()))
    .route("/work", workRoutes(config.folders, attachmentsFolder()));

/** Claude Code's own folder here, whose CLAUDE.md and skills Codex follows too. */
const claudeFolder = () => process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude");

const codexHome = (dir: string) => join(dir, "codex-home");

/** The agent CLIs this client can run, each with its own pinned adapter and this machine's own login. `dir` is the client's own folder. */
export const agentStarters = (config: () => ClientConfig, dir: string): AgentStarters => ({
  claude: {
    command: claudeAdapterCommand,
    rules: { session: ClaudeSession, folders: () => config().folders, prepare: withAttachments },
  },
  codex: {
    command: () =>
      codexAdapterCommand({ dir: codexHome(dir), claudeDir: claudeFolder(), attachments: attachmentsFolder() }),
    rules: {
      session: CodexSession,
      folders: () => config().folders,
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
