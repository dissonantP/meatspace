import { existsSync, lstatSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { RequestPermissionResponse } from "@agentclientprotocol/sdk";
import { AGENT_CLIS, type AgentCliId, type LoosestMode } from "@meatspace/shared";
import { Hono } from "hono";
import { z } from "zod";
import { allowsAnswer, modesUpTo } from "../agents/cli/loosest";
import type { Attached, Attachment, Command, HolderMessage, ToHolder } from "../agents/holder/protocol";
import { writeJsonFile } from "../json-file";
import { linesOf, OPTIONS, Sent, UnknownCommand } from "../machines/holder-api";
import { modeRefused, ownCommandIn, sessionParams } from "./agent-input";
import type { AgentStarters, AgentsHere } from "./agents";
import { agentsForFile, type ClientConfig, ownerOf } from "./config";

/** Whom the agents that run were started for, and under which limit. What's kept here is what they were last found to be. */
const For = z.object({ owner: z.string(), loosestMode: z.string() });
type For = z.infer<typeof For>;

/** Beside the holder's program: which version of it that is (scripts/pack-client.ts). */
export const VERSION = "version";

/**
 * This machine's agents, for the server, which attaches to what runs them through here (../machines/holder-api.ts): what
 * it wants done is checked and made anew by this machine's rules, and what the agents say is passed on as it is.
 */
export class HeldAgents {
  /** Lets go of the server that's attached. */
  private used: (() => void) | undefined;
  /** One thing at a time: attaching, or ending them. */
  private working: Promise<unknown> = Promise.resolve();
  /** The process that runs them, once it was attached to, and every session it had since. */
  readonly known: { pid?: number; sessions: Set<string> } = { sessions: new Set() };

  constructor(
    /** What runs them. */
    private readonly agents: AgentsHere,
    private readonly opts: {
      /** The client's own folder. */
      dir: string;
      config: () => Pick<ClientConfig, "loosestMode">;
      starters: AgentStarters;
      log?: (line: string) => void;
    },
  ) {}

  /** To be called as the client starts: agents that were another Meatspace's, or under another limit, end; and an old holder that runs none makes way. */
  start(): Promise<void> {
    return this.inTurn(async () => {
      if (!this.fits()) return this.endNow();
      const head = await this.look();
      if (!head.snapshot.sessions.length && this.updateWaits(head) !== undefined) await this.agents.end(head.pid);
    });
  }

  /** Ends all of them, with what runs them. */
  end(): Promise<void> {
    return this.inTurn(() => this.endNow(true));
  }

  /** Lets go of the server: they go on. */
  letGo() {
    this.used?.();
    this.used = undefined;
  }

  /**
   * The client was told to end, to be started again. If the one installed by now is from before agents ran apart, it
   * doesn't know of these, and would run them a second time.
   */
  async makeWay(): Promise<void> {
    const { next } = this.agents;
    if (next && !existsSync(next)) await this.end();
  }

  /** The client ends, and with it those that can't go on without it. */
  close() {
    this.letGo();
    this.agents.close?.();
  }

  /** The server attaches: `input` is what it sends. One that was attached is let go, being the same server's from before. */
  attach(input: ReadableStream<Uint8Array> | null): Promise<Response> {
    return this.inTurn(async () => {
      this.letGo();
      if (!this.fits()) await this.endNow();
      const encoder = new TextEncoder();
      let out!: ReadableStreamDefaultController<Uint8Array>;
      let open = true;
      let detach = () => {};
      const over = () => {
        if (open) out.close();
        open = false;
      };
      const body = new ReadableStream<Uint8Array>(
        {
          start: (controller) => {
            out = controller;
          },
          cancel: () => {
            open = false;
            detach();
          },
        },
        { highWaterMark: 0, size: (chunk) => chunk?.byteLength ?? 0 },
      );
      const say = (message: unknown) => {
        if (open) out.enqueue(encoder.encode(`${JSON.stringify(message)}\n`));
      };
      let early: HolderMessage[] | undefined = [];
      const attachment = await this.agents.attach(
        (message) => {
          if (message.type === "event") this.known.sessions.add(message.event.session);
          if (early) early.push(message);
          else say(message);
        },
        over,
        () => -(out.desiredSize ?? 0),
      );
      detach = attachment.detach;
      const letGo = () => {
        detach();
        over();
      };
      this.used = letGo;
      const { events, protocol, holder, pid, generation, snapshot } = attachment;
      this.known.pid = pid;
      for (const { session } of snapshot.sessions) this.known.sessions.add(session);
      const updateWaits = this.updateWaits(attachment);
      const head = { protocol, holder, pid, generation, snapshot, ...(updateWaits !== undefined && { updateWaits }) };
      say({ ...head, events: events.length });
      for (const event of events) say(event);
      for (const message of early) say(message);
      early = undefined;
      if (input) void this.pass(input, attachment, say).finally(letGo);
      return new Response(body, { headers: { "content-type": "application/x-ndjson" } });
    });
  }

  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const done = this.working.then(work);
    this.working = done.catch(() => undefined);
    return done;
  }

  /** Attaches for a moment, to see what's there. */
  private async look(): Promise<Attached> {
    const attachment = await this.agents.attach(
      () => undefined,
      () => undefined,
    );
    attachment.detach();
    return attachment;
  }

  /** One that runs none may stay, unless `always`. */
  private async endNow(always = false) {
    this.letGo();
    const { owner, loosestMode } = this.now();
    const head = await this.look();
    if (always || head.snapshot.adapters.length) await this.agents.end(head.pid);
    // Only now: a client that ends before this does it again.
    if (owner !== undefined) writeJsonFile(this.file, { owner, loosestMode } satisfies For);
  }

  /** Whether the agents that run are this owner's, under the limit there is now. */
  private fits(): boolean {
    const now = this.now();
    try {
      const then = For.parse(JSON.parse(readFileSync(this.file, "utf8")));
      return then.owner === now.owner && then.loosestMode === now.loosestMode;
    } catch {
      return false;
    }
  }

  private now(): { owner: string | undefined; loosestMode: LoosestMode } {
    return { owner: ownerOf(this.opts.dir), loosestMode: this.opts.config().loosestMode };
  }

  private get file() {
    return agentsForFile(this.opts.dir);
  }

  /** Since when a newer version of what runs them is here (ms), if the one that runs is another. */
  private updateWaits({ packages }: Pick<Attached, "packages">): number | undefined {
    const { next } = this.agents;
    if (!next || !existsSync(next)) return undefined;
    const [running, installed] = [versionOf(new URL(packages).pathname), versionOf(next)];
    if (installed === undefined || running === installed) return undefined;
    // The link that an install puts there last (deploy/client/install.sh).
    return lstatSync(dirname(dirname(next))).mtimeMs;
  }

  /** Passes on what the server sends, each as this machine makes it. */
  private async pass(
    input: ReadableStream<Uint8Array>,
    { packages, snapshot, send, confirm }: Attachment,
    say: (message: object) => void,
  ) {
    // Which CLI each of its adapters is.
    const clis = new Map(snapshot.adapters.map(({ adapter, cli }) => [adapter, cli]));
    try {
      for await (const line of linesOf(input)) {
        const message = this.checked(line, packages, clis);
        if ("refused" in message) say(message.refused);
        else if ("command" in message) send(message.command);
        else confirm(message.confirm.session, message.confirm.n);
      }
    } catch (e) {
      // Mostly the connection that went; the server comes back with what wasn't done.
      this.opts.log?.(`the server's messages to the agents ended: ${(e as Error).message}`);
    }
  }

  private checked(line: string, packages: string, clis: Map<string, AgentCliId>): ToHolder | { refused: object } {
    const raw: unknown = JSON.parse(line);
    const sent = Sent.safeParse(raw);
    if (!sent.success) {
      // A newer server's, or one that isn't as it should be; without an id nobody waits for it.
      const { id, type } = UnknownCommand.parse(raw).command;
      const message = `this machine's client doesn't take that ${type}`;
      return { refused: { type: "done", command: id, kind: type, outcome: { error: { message } } } };
    }
    if ("confirm" in sent.data) return sent.data;
    const { command } = sent.data;
    try {
      return { command: this.allowed(command, packages, clis) };
    } catch (e) {
      const why = (e as Error).message;
      console.error(`refused from the server: ${why}`);
      // The agent waits for its answer, and gets none it could go on with.
      if (command.type === "answer") return { command: { ...command, answer: { outcome: { outcome: "cancelled" } } } };
      // The holder ends it with that, in the order of everything else.
      return { command: withRefusal(command, why) };
    }
  }

  /** The command as this machine has it done; fails if it doesn't. */
  private allowed(command: Command, packages: string, clis: Map<string, AgentCliId>): Command {
    const { loosestMode } = this.opts.config();
    const { starters } = this.opts;
    switch (command.type) {
      case "adapter_start": {
        const starter = starters[command.cli];
        if (!starter) throw new Error(`this machine's client can't run ${AGENT_CLIS[command.cli]}`);
        const env = starter.env?.(packages);
        // One that comes again stays what it was: its sessions go by that CLI's rules.
        if ((clis.get(command.id) ?? command.cli) !== command.cli) throw new Error("that id is another CLI's");
        clis.set(command.id, command.cli);
        return { ...command, ...(env && { env }) };
      }
      case "adapter_request":
        if (command.method !== "auth/status") throw new Error(`this machine doesn't take ${command.method}`);
        return { ...command, params: {} };
      case "start":
      case "load": {
        // By the adapter it goes to, whatever it looks like: the other CLI's rules would let it run without its own limits.
        const starter = starters[clis.get(command.adapter) ?? unknownAdapter()];
        if (!starter) throw new Error("this machine's client can't run that agent");
        return { ...command, params: sessionParams(command.params, starter.rules) } as Command;
      }
      case "prompt":
      case "steer": {
        const own = ownCommandIn(command.prompt as { text?: unknown }[]);
        if (own) throw new Error(own);
        return { ...command, modes: modesUpTo(loosestMode) };
      }
      case "set_mode": {
        const refused = modeRefused(loosestMode, command.modeId);
        if (refused) throw new Error(refused);
        return command;
      }
      case "set_option":
        if (!(OPTIONS as readonly string[]).includes(command.configId))
          throw new Error("this machine doesn't take that option");
        return command;
      case "answer": {
        const { outcome } = command.answer as Partial<RequestPermissionResponse>;
        if (outcome?.outcome !== "selected") return command;
        const { optionId } = outcome;
        if (!allowsAnswer(loosestMode, optionId)) throw new Error(`this machine doesn't allow the answer ${optionId}`);
        return command;
      }
      default:
        return command;
    }
  }
}

function unknownAdapter(): never {
  throw new Error("the agent process isn't running");
}

/** Without anything that could be large or do something: only what says whose it is. */
function withRefusal(command: Command, refused: string): Command {
  switch (command.type) {
    case "start":
    case "load": {
      const { sessionId } = command.params as { sessionId?: string };
      return { ...command, params: { cwd: "/", mcpServers: [], ...(sessionId && { sessionId }) } as never, refused };
    }
    case "prompt":
    case "steer":
      return { ...command, prompt: [], refused };
    default:
      return { ...command, refused };
  }
}

function versionOf(program: string): string | undefined {
  try {
    return readFileSync(join(dirname(program), VERSION), "utf8").trim();
  } catch {
    return undefined;
  }
}

/** The requests in ../machines/holder-api.ts. */
export const heldRoutes = (held: HeldAgents) =>
  new Hono()
    .post("/", (c) =>
      held.attach(c.req.raw.body).catch((e: Error) => c.json({ error: e.message, kind: "holder" }, 503)),
    )
    .delete("/", async (c) => {
      await held.end();
      return c.body(null, 204);
    });
