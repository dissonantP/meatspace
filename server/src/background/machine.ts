import { type AgentCliId, type BackgroundMachine, readyOr } from "@meatspace/shared";
import type { z } from "zod";
import { backgroundCli, type DetectClis } from "../agents/clis";
import { isMeatspaceHost, meatspaceHost } from "../agents/off-machine";
import { SummarizerError } from "../chain/summarizer";
import { LEVEL_NAMES, type MachineLevels } from "../machines/levels";
import { DisconnectedError } from "../machines/link";
import { WriteAnswer, type WriteRequest, WriterState } from "../machines/writer-api";

/** The machine chosen for background work can't do it now: what waits on it keeps, or is tried again. */
export class Unavailable extends SummarizerError {}

/** The other machines, as far as background work needs them (see ../machines/machines.ts). */
export type Writers = {
  list(): {
    name: string;
    connected: boolean;
    error?: string | undefined;
    needs?: string | undefined;
    asleep?: boolean | undefined;
  }[];
  /** See Machines.asleep and Machines.wake. */
  asleep?(name: string): boolean;
  wake?(name: string): Promise<void> | undefined;
  /** Whether its client can write; false for one from before it could. */
  writes(name: string): boolean;
  whenConnected(name: string, signal: AbortSignal): Promise<void>;
  ask<T>(
    name: string,
    path: string,
    schema: z.ZodType<T>,
    init?: { method: string; body: string },
    limits?: { bytes: number; ms: number },
  ): Promise<T>;
};

type Options = {
  /** The machine the user picked (settings.json's `summaries.host`); none is Meatspace's own. */
  chosen: () => string | undefined;
  machines: Writers;
  levels: MachineLevels;
  /** Meatspace's own machine's agent CLIs. */
  detectHere: () => ReturnType<DetectClis>;
};

/** How long what a machine said it can write with is kept: each look starts its agent CLI. */
const LOOKED_FOR_MS = 60_000;
/** A text it wrote: a summary or a briefing is a few KB. */
const MOST_BYTES = 256 * 1024;
/** Beyond the run's own time limit: the look at the login before it, and the way there and back. */
const EXTRA_MS = 90_000;
/** How long a run waits for a machine that's still being reached, as right after a restart. */
const CONNECT_MS = 20_000;

const WHY = {
  "not-found": "has no agent CLI to write it",
  "not-logged-in": "isn't logged in",
  "api-key": "uses an API key, which Meatspace doesn't run",
  stopped: "took too long to write",
  exit: "couldn't write it",
  empty: "wrote nothing",
};

/**
 * Where Meatspace's own work with an agent CLI is done: summaries, briefings, descriptions, daily goals, the reading of a machine's own files and the
 * needs-you judge, and whose login and plan that is. It's Meatspace's machine unless the user picked another, and it
 * never goes to any other than that: what these are written from is the user's chats from every machine.
 */
export class BackgroundWork {
  private looked: { host: string; at: number; state: Promise<WriterState> } | undefined;
  private readonly here: ReturnType<typeof backgroundCli>;

  constructor(private readonly opts: Options) {
    this.here = backgroundCli(opts.detectHere);
  }

  host(): string {
    return this.opts.chosen() ?? meatspaceHost();
  }

  /** Why a machine can't be picked, if it can't. */
  refusal(name: string): string | undefined {
    if (isMeatspaceHost(name)) return undefined;
    if (!this.opts.machines.list().some((m) => m.name === name)) return `${name} has no Meatspace client`;
    // What it writes reaches every agent, and it's given every chat: what only a trusted machine may.
    if (this.opts.levels.ofMachine(name) !== "full") return `${name} needs ${LEVEL_NAMES.full}`;
    return undefined;
  }

  /** Why the machine picked can't do the work now, as far as that's known without asking it. */
  problem(): string | undefined {
    const host = this.host();
    if (isMeatspaceHost(host)) return undefined;
    const no = this.refusal(host);
    if (no) return no;
    const machine = this.opts.machines.list().find((m) => m.name === host);
    if (machine?.needs === "update") return `${host}'s client needs an update`;
    // One that was let go is woken by the run.
    if (!machine?.connected && !machine?.asleep) return `${host} is offline`;
    return this.opts.machines.writes(host) ? undefined : `${host}'s client needs an update`;
  }

  /** The CLI that does it: `chosen`, unless that one isn't ready there and another is (see backgroundCli). */
  async cli(chosen?: AgentCliId): Promise<AgentCliId> {
    const host = this.host();
    if (isMeatspaceHost(host)) return this.here(chosen);
    await this.reached(host);
    // One that can't be asked isn't: the run says why.
    const state = this.problem() ? undefined : await this.state(host).catch(() => undefined);
    return readyOr(chosen ?? "claude", state?.ready ?? []) as AgentCliId;
  }

  /** Whether the machine picked, if it's another one, has an agent CLI ready to write with. */
  async readyElsewhere(): Promise<boolean> {
    const host = this.host();
    if (isMeatspaceHost(host) || this.problem() || this.opts.machines.asleep?.(host)) return false;
    return (await this.state(host)).ready.length > 0;
  }

  private state(host: string): Promise<WriterState> {
    const { looked } = this;
    if (looked?.host === host && Date.now() - looked.at < LOOKED_FOR_MS) return looked.state;
    const state = this.opts.machines.ask(host, "/writer", WriterState);
    this.looked = { host, at: Date.now(), state };
    state.catch(() => {
      this.looked = undefined;
    });
    return state;
  }

  /** Has the machine picked, which isn't Meatspace's, write from `request`'s prompt. */
  async write(request: WriteRequest): Promise<string> {
    const host = this.host();
    await this.opts.machines.wake?.(host)?.catch(() => undefined);
    await this.reached(host);
    const problem = this.problem();
    if (problem) throw new Unavailable(problem);
    const answer = await this.opts.machines
      .ask(
        host,
        "/writer",
        WriteAnswer,
        { method: "POST", body: JSON.stringify(request) },
        { bytes: MOST_BYTES, ms: request.timeoutSeconds * 1000 + EXTRA_MS },
      )
      .catch((e: Error) => {
        // Only what this side says of the connection is repeated: the machine's words would read as Meatspace's.
        const why = e instanceof DisconnectedError ? `: ${e.message}` : "";
        throw new Unavailable(`${host} didn't answer${why}`);
      });
    if ("unavailable" in answer) {
      this.looked = undefined;
      throw new Unavailable(`${host} ${WHY[answer.unavailable]}`);
    }
    if ("failed" in answer) throw new SummarizerError(`${host} ${WHY[answer.failed]}`);
    const text = printable(answer.text);
    if (!text) throw new SummarizerError(`${host} ${WHY.empty}`);
    return text;
  }

  private async reached(host: string) {
    const machine = this.opts.machines.list().find((m) => m.name === host);
    // One that was tried and failed isn't waited for: its error stands until it's reached.
    if (!machine || machine.connected || machine.asleep || machine.error || this.refusal(host)) return;
    await this.opts.machines.whenConnected(host, AbortSignal.timeout(CONNECT_MS)).catch(() => undefined);
  }

  /** For Admin: where it's done, what could do it, and why it can't now if it can't. */
  async status(): Promise<BackgroundMachine> {
    const host = this.host();
    const names = [meatspaceHost(), ...this.opts.machines.list().map((m) => m.name)];
    const machines = names.map((name) => {
      const no = this.refusal(name);
      return { name, ...(no && { no }) };
    });
    const problem = this.problem() ?? (await this.loginProblem(host));
    return { host, machines, ...(problem && { problem }) };
  }

  private async loginProblem(host: string) {
    if (isMeatspaceHost(host)) return undefined;
    const state = await this.state(host).catch(() => undefined);
    return state && !state.ready.length ? `${host} ${WHY[state.why ?? "not-logged-in"]}` : undefined;
  }
}

/** Another machine's words, without what only steers a terminal or hides text. */
export const printable = (text: string) => text.replace(/(?![\n\t\u200d])[\p{Cc}\p{Cf}]/gu, "").trim();
