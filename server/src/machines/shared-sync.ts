import { createHash } from "node:crypto";
import { SharedResult, type SharedSet, type SharedState } from "@meatspace/shared";
import type { MachineInstructions } from "../instructions/machine-instructions";
import type { Sharing } from "../instructions/sharing";
import type { Machines } from "./machines";

/** How often the files are looked at again: agents edit them too, not only Admin. */
const LOOK_MS = 30_000;
const ANSWER = { bytes: 1024 * 1024, ms: 60_000 };

type Sent = {
  /** Of what the machine last got. */
  hash?: string;
  /** The send under way, which the next one waits for. */
  sending?: Promise<void>;
};

/**
 * Keeps the machines that take the shared instructions in step: each gets everything, and its own instructions, when it
 * connects and again whenever that has changed.
 */
export class SharedSync {
  private readonly sent = new Map<string, Sent>();
  private readonly timer: NodeJS.Timeout;

  constructor(
    private readonly machines: Machines,
    readonly sharing: Sharing,
    readonly own: MachineInstructions,
    every = LOOK_MS,
  ) {
    machines.on("change", this.changed);
    this.timer = setInterval(() => void this.all(), every);
    this.timer.unref();
  }

  close() {
    clearInterval(this.timer);
    this.machines.off("change", this.changed);
  }

  /** How it went with the machine last, also while it's away. */
  state(name: string): SharedState | undefined {
    return this.sharing.state(name);
  }

  /** Resolves once what's being sent to the machine is. */
  async settled(name: string): Promise<void> {
    await this.sent.get(name)?.sending;
  }

  /** Sends what's changed to each. */
  async all(): Promise<void> {
    const names = [...this.sent.keys()].filter((name) => this.machines.shares(name));
    if (!names.length) return;
    await Promise.all(names.map((name) => this.send(name)));
  }

  /** Sends to the machine if it takes them and what it's to have has changed; with `take`, in any case. */
  send(name: string, take?: string[]): Promise<void> {
    if (!this.machines.shares(name)) return Promise.resolve();
    const sent = this.sent.get(name) ?? {};
    this.sent.set(name, sent);
    const next = (sent.sending ?? Promise.resolve()).then(() => this.put(name, sent, take));
    sent.sending = next;
    return next;
  }

  private readonly changed = (name: string) => {
    if (!this.machines.shares(name)) return void this.sent.delete(name);
    // Only the first word of a connection: the rest of its changes are about other things.
    if (!this.sent.has(name)) void this.send(name);
  };

  private async put(name: string, sent: Sent, take?: string[]) {
    try {
      const release = this.machines.releaseOf(name);
      const { set: shared, left } = this.sharing.setFor(name, this.machines.sharesCode(name), release);
      const set: SharedSet = { ...shared, machine: this.own.get(name).body };
      const hash = createHash("sha256")
        .update(JSON.stringify([set, left]))
        .digest("hex");
      if (hash === sent.hash && !take) return;
      const result = await this.machines.ask(
        name,
        "/instructions",
        SharedResult,
        {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ...set, ...(take && { take }) } satisfies SharedSet),
        },
        ANSWER,
      );
      sent.hash = hash;
      this.sharing.record(name, {
        kept: result.kept,
        left: [...left, ...result.left],
        hooks: result.hooks,
        at: new Date().toISOString(),
      });
    } catch (e) {
      // Tried again at the next look.
      sent.hash = undefined;
      this.sharing.record(name, { ...this.sharing.state(name), error: e instanceof Error ? e.message : String(e) });
    }
  }
}
