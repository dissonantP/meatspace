import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { Hono } from "hono";
import { quote } from "../agents/host-exec";
import { resolveWorkingFolder } from "../agents/registry";
import { withBody } from "../http";
import { type MachineTerminal, MachineTerminalChange, MachineTerminalRequest } from "../machines/terminals-api";
import { failureOf } from "../machines/work-api";
import { TerminalRequestError } from "../terminals/backend";
import { LOGIN_COMMANDS } from "../terminals/remote";
import type { ClientConfig } from "./config";
import { Pty } from "./pty";

/** Terminals open at once, at most. */
const MOST = 32;
/** What one viewer may be behind by; then it's let go, and comes back for what's on the screen. */
const MOST_BEHIND = 8 * 1024 * 1024;

type Held = Omit<MachineTerminal, "cols" | "rows"> & { pty: Pty };

/** The terminals open here for the server. */
export class Terminals {
  private readonly held = new Map<string, Held>();

  start({ spaceId, name = "", run }: MachineTerminalRequest, folders: readonly string[]): MachineTerminal {
    if (this.held.size >= MOST) throw new TerminalRequestError(`${MOST} terminals are open there already`);
    const cwd = "shell" in run ? resolveWorkingFolder(run.shell, folders) : homedir();
    const pty = new Pty(cwd, "login" in run ? `exec ${LOGIN_COMMANDS[run.login].map(quote).join(" ")}` : undefined);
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

  stopAll() {
    for (const { pty } of this.held.values()) pty.kill();
    this.held.clear();
  }
}

const described = ({ pty, ...terminal }: Held): MachineTerminal => ({ ...terminal, ...pty.size });

/** What the terminal prints, from what's on its screen now until it ends; and what's typed into it, from `input`. */
function io(pty: Pty, input: ReadableStream<Uint8Array> | null): Response {
  let leave: () => void = () => undefined;
  let left = false;
  const body = new ReadableStream<Uint8Array>(
    {
      start(out) {
        leave = pty.view((chunk) => {
          if (left) return;
          if ((out.desiredSize ?? 0) < -MOST_BEHIND) {
            left = true;
            out.error(new Error("too far behind"));
            leave();
          } else out.enqueue(chunk);
        });
        void pty.ended.then(() => {
          if (!left) out.close();
          left = true;
          leave();
        });
      },
      cancel() {
        left = true;
        leave();
      },
    },
    new ByteLengthQueuingStrategy({ highWaterMark: 0 }),
  );
  const type = async () => {
    for await (const chunk of input ?? []) await pty.write(chunk);
  };
  // The connection went, or whoever typed did.
  type().catch(() => undefined);
  return new Response(body);
}

/** The requests in ../machines/terminals-api.ts. */
export const terminalRoutes = (terminals: Terminals, config: Pick<ClientConfig, "folders" | "terminals">) =>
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
    .post("/", withBody(MachineTerminalRequest), (c) => c.json(terminals.start(c.var.body, config.folders), 201))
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
