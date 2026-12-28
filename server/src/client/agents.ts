import type { AgentCliId } from "@meatspace/shared";
import { Hono } from "hono";
import { adapterCommand, type EnvChange } from "../agents/holder/adapters";
import { Holder } from "../agents/holder/holder";
import { type AgentProcess, spawnAgent } from "../agents/holder/process";
import type { HolderInterface } from "../agents/holder/protocol";
import { RemoteHolder } from "../agents/holder/remote";
import { endProcess } from "../agents/holder-update";
import type { InputRules } from "./agent-input";
import type { HeldAgents } from "./held-agents";

/** What the server may ask of each agent CLI's adapter on this machine. */
export type AgentStarters = Partial<
  Record<
    AgentCliId,
    {
      rules: InputRules;
      /** What its adapter needs besides its environment; `packages` is a file beside its `node_modules`. */
      env?: (packages: string) => EnvChange;
    }
  >
>;

/** What runs this machine's agents. */
export interface AgentsHere extends HolderInterface {
  /** Ends it with every agent; who attaches next finds another. `pid`: its process, as it said. */
  end(pid: number): Promise<void>;
  /** Its program that starts next, if it has one of its own. */
  readonly next?: string | undefined;
  /** For one that can't go on without the client: ends every agent. */
  close?(): void;
}

/** What runs the agents is a process of its own, found in `folder`: they go on while the client is replaced. */
export const agentsApart = (folder: string, next?: string, tryForMs?: number, start?: () => void): AgentsHere =>
  Object.assign(new RemoteHolder(folder, tryForMs, start), { end: endProcess, next });

/** The client runs the agents itself, where nothing would keep another process running: they end with it. */
export class AgentsInHere implements AgentsHere {
  private holder: Holder;

  constructor(
    private readonly spawn: (cli: AgentCliId, env?: EnvChange) => AgentProcess = (cli, env) =>
      spawnAgent(adapterCommand(cli, env)),
  ) {
    this.holder = this.another();
  }

  attach(...args: Parameters<HolderInterface["attach"]>) {
    return this.holder.attach(...args);
  }

  async end() {
    this.close();
    this.holder = this.another();
  }

  close() {
    this.holder.end();
  }

  private another() {
    return new Holder(this.spawn, undefined, undefined, true);
  }
}

/** What's left here of ../machines/agents-api.ts, which a server asks for that lets the machine go, or is older than this client. */
export const agentRoutes = (held: HeldAgents) =>
  new Hono()
    .delete("/", async (c) => {
      await held.end();
      return c.body(null, 204);
    })
    .post("/:cli", async (c) => {
      // It doesn't know of any that went on.
      await held.end();
      return c.json({ error: "this machine's client is newer than Meatspace, which has to be updated too" }, 409);
    });
