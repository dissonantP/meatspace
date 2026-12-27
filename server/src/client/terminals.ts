import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { Hono } from "hono";
import { quote } from "../agents/host-exec";
import { resolveWorkingFolder } from "../agents/registry";
import { claudeAccounts } from "../claude-accounts/here";
import { follow } from "../follow";
import { withBody } from "../http";
import { type MachineTerminal, MachineTerminalChange, MachineTerminalRequest } from "../machines/terminals-api";
import { failureOf } from "../machines/work-api";
import { TerminalRequestError } from "../terminals/backend";
import { LOGIN_COMMANDS } from "../terminals/remote";
import type { ClientConfig } from "./config";
import { Pty } from "./pty";

/** Terminals open at once, at most. */
const MOST = 32;

type Held = Omit<MachineTerminal, "cols" | "rows"> & { pty: Pty };

/** The terminals open here for the server. */
export class Terminals {
  private readonly held = new Map<string, Held>();

  start(
    { spaceId, name = "", run }: MachineTerminalRequest,
    { folders, claudeAccounts }: Pick<ClientConfig, "folders" | "claudeAccounts">,
  ): MachineTerminal {
    if (this.held.size >= MOST) throw new TerminalRequestError(`${MOST} terminals are open there already`);
    const cwd = "shell" in run ? resolveWorkingFolder(run.shell, folders) : homedir();
    const pty = new Pty(cwd, command(run, claudeAccounts));
    const terminal = { id: randomUUID(), spaceId, name, cwd, pty };
    this.held.set(terminal.id, terminal);
    void pty.ended.then(() => this.held.delete(terminal.id));
    return described(terminal);
  }

  list(): MachineTerminal[] {
    return [...this.held.values()].map(described);
  }

  get(id: string) {
    return this.held.get(id);
  }

  /** Each with the process it runs as, for the task manager. */
  processes() {
    return [...this.held.values()].map(({ name, spaceId, pty }) => ({ name, spaceId, pid: pty.pid }));
  }

  stopAll() {
    for (const { pty } of this.held.values()) pty.kill();
    this.held.clear();
  }
}

/** What runs in the terminal instead of a shell, if anything does. */
function command(run: MachineTerminalRequest["run"], claudeAccountsOn: boolean): string | undefined {
  const exec = (argv: readonly string[]) => `exec ${argv.map(quote).join(" ")}`;
  if ("login" in run) return exec(LOGIN_COMMANDS[run.login]);
  if (!("addAccount" in run)) return undefined;
  if (!claudeAccountsOn) throw new TerminalRequestError("switching accounts is off on that machine");
  // A folder of the client's own making: the server names no path.
  return exec(["env", `CLAUDE_CONFIG_DIR=${claudeAccounts().startAdd()}`, ...LOGIN_COMMANDS.claude]);
}

const described = ({ pty, ...terminal }: Held): MachineTerminal => ({ ...terminal, ...pty.size });

/** What the terminal prints, from what's on its screen now until it ends; and what's typed into it, from `input`. */
function io(pty: Pty, input: ReadableStream<Uint8Array> | null): Response {
  const type = async () => {
    for await (const chunk of input ?? []) await pty.write(chunk);
  };
  // The connection went, or whoever typed did.
  type().catch(() => undefined);
  return new Response(follow((onData) => pty.view(onData), pty.ended));
}

/** The requests in ../machines/terminals-api.ts. */
export const terminalRoutes = (
  terminals: Terminals,
  config: Pick<ClientConfig, "folders" | "terminals" | "claudeAccounts">,
) =>
  new Hono<{ Variables: { terminal: Held } }>()
    .onError((e, c) => c.json(failureOf(e), 400))
    .use(async (_, next) => {
      if (!config.terminals)
        throw new TerminalRequestError(
          "terminals are turned off on that machine, which only its owner can change there",
        );
      await next();
    })
    .get("/", (c) => c.json(terminals.list()))
    .post("/", withBody(MachineTerminalRequest), (c) => c.json(terminals.start(c.var.body, config), 201))
    .use("/:id/*", async (c, next) => {
      const terminal = terminals.get(c.req.param("id"));
      if (!terminal) return c.json({ error: "no such terminal" }, 404);
      c.set("terminal", terminal);
      await next();
    })
    .patch("/:id", withBody(MachineTerminalChange), (c) => {
      const { terminal, body } = c.var;
      if ("name" in body) terminal.name = body.name;
      else terminal.pty.resize(body);
      return c.body(null, 204);
    })
    .delete("/:id", (c) => {
      c.var.terminal.pty.kill();
      return c.body(null, 204);
    })
    .post("/:id/io", (c) => io(c.var.terminal.pty, c.req.raw.body));
