import { setTimeout as sleep } from "node:timers/promises";
import type { MachineInfo } from "@meatspace/shared";
import { z } from "zod";
import { sitesKey, siteToken } from "../site/address";
import { type AnswerLimits, DisconnectedError } from "./link";
import type { Machines } from "./machines";
import { type SiteMessage, SiteMessages, type SitesThere, type SiteThere, WAIT_MS } from "./sites-api";

/** How often a machine is told of its Sites again, if they changed: one was deleted, or the password is another. */
const CHECK_MS = 10_000;
/** A message that couldn't be delivered is tried again after this. */
const AGAIN_MS = 60_000;
const LISTEN: AnswerLimits = { bytes: 16 * 1024 * 1024, ms: WAIT_MS + 15_000 };
/** What opening a Site waits for its machine at most: it may know the Site already. */
const OPEN_MS = 3000;

const NOTHING = z.undefined();

/** What happened to a message: it's in the agent's inbox, there's no use for it, or it can't be delivered now. */
export type Delivered = "taken" | "dropped" | "later";

type Options = {
  machines: Machines;
  /** The Sites of the spaces on that machine. */
  on: (machine: string) => SiteThere[];
  /** The secret that signs Meatspace's login. */
  secret: () => string;
  /** The address the user has given that machine's Sites, if any. */
  addressOf: (machine: string) => string | undefined;
  deliver: (machine: string, message: SiteMessage) => Promise<Delivered>;
};

/**
 * The Sites on other machines, which their clients serve: tells each client of its own, and takes what their handlers
 * have to say to agents.
 */
export class MachineSites {
  /** What each machine was last told on the connection it has now. */
  private readonly told = new Map<string, string>();
  private readonly telling = new Map<string, Promise<void>>();
  /** The last message taken on each machine's connection, or passed over for now. */
  private readonly after = new Map<string, number>();
  private readonly listening = new Set<string>();
  private readonly timer: NodeJS.Timeout;
  private readonly stopped = new AbortController();

  constructor(private readonly opts: Options) {
    opts.machines.on("change", this.onChange);
    this.timer = setInterval(() => {
      for (const { name, connected } of opts.machines.list())
        if (connected && !this.telling.has(name)) this.tryTelling(name);
    }, CHECK_MS);
    this.timer.unref();
  }

  close() {
    this.stopped.abort();
    clearInterval(this.timer);
    this.opts.machines.off("change", this.onChange);
  }

  /** Where the space's Site on `machine` is, for a week; undefined if that machine's Sites have no address. */
  async address(spaceId: string, machine: string): Promise<string | undefined> {
    const address = this.opts.addressOf(machine);
    if (!address) return undefined;
    await this.opts.machines.wake(machine)?.catch(() => undefined);
    // It may be new. Without Meatspace that machine goes on with the Sites it knows.
    await Promise.race([this.tell(machine).catch(() => undefined), sleep(OPEN_MS, undefined, { ref: false })]);
    return `${address}/${spaceId}/${siteToken(this.key(machine), spaceId)}/`;
  }

  private key(machine: string) {
    return sitesKey(this.opts.secret(), machine);
  }

  private readonly onChange = (name: MachineInfo["name"]) => {
    this.told.delete(name);
    this.after.delete(name);
    if (!this.opts.machines.connected(name)) return;
    this.tryTelling(name);
    void this.listen(name);
  };

  private tryTelling(name: string) {
    this.tell(name).catch((e) => {
      if (!(e instanceof DisconnectedError)) console.error(`the Sites on ${name}:`, e.message);
    });
  }

  /** Tells the machine of its Sites unless it knows; one after the other, so the last it hears is how they are. */
  private tell(name: string): Promise<void> {
    const told = (this.telling.get(name) ?? Promise.resolve())
      .catch(() => undefined)
      .then(async () => {
        const body = JSON.stringify({ key: this.key(name), sites: this.opts.on(name) } satisfies SitesThere);
        if (this.told.get(name) === body) return;
        await this.opts.machines.ask(name, "/sites", NOTHING, { method: "PUT", body });
        this.told.set(name, body);
      })
      .finally(() => {
        if (this.telling.get(name) === told) this.telling.delete(name);
      });
    this.telling.set(name, told);
    return told;
  }

  /**
   * Takes the machine's messages for as long as it's connected. One that can't be delivered now holds up only those of
   * its own space, which stay in order.
   */
  private async listen(name: string) {
    if (this.listening.has(name)) return;
    this.listening.add(name);
    const { machines, deliver } = this.opts;
    const { signal } = this.stopped;
    /** The spaces whose messages wait, and until when. */
    const waiting = new Set<string>();
    let retryAt = 0;
    while (machines.connected(name) && !signal.aborted) {
      try {
        if (waiting.size && Date.now() > retryAt) {
          waiting.clear();
          this.after.delete(name);
        }
        const after = this.after.get(name) ?? 0;
        const messages = await machines.ask(
          name,
          `/sites/messages?after=${after}`,
          SiteMessages,
          { signal, passive: true },
          LISTEN,
        );
        this.after.set(name, Math.max(after, ...messages.map(({ n }) => n)));
        for (const message of messages) {
          if (waiting.has(message.space)) continue;
          if ((await deliver(name, message)) === "later") {
            if (!waiting.size) retryAt = Date.now() + AGAIN_MS;
            waiting.add(message.space);
          } else await machines.ask(name, `/sites/messages/${message.id}`, NOTHING, { method: "DELETE" });
        }
      } catch (e) {
        if (signal.aborted) return;
        // On the next connection all that's still there comes again.
        this.after.delete(name);
        waiting.clear();
        if (e instanceof DisconnectedError) await sleep(100);
        else {
          console.error(`messages from the Sites on ${name}:`, (e as Error).message);
          await sleep(CHECK_MS);
        }
      }
    }
    this.listening.delete(name);
  }
}
