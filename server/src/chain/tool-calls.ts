import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { z } from "zod";
import { type CurrentCall, currentCall } from "../agents/holder/current-call";
import { isMeatspaceHost } from "../agents/off-machine";

/** A result over this isn't kept, nor one that would bring a machine's over the second. */
const MAX_RESULT = 1_000_000;
const MAX_RESULTS = 50_000_000;
/** The file is written anew once this much was added to it. */
const MAX_ADDED = 10_000_000;

const Entry = z.object({
  call: z.string(),
  host: z.string(),
  session: z.string(),
  tool: z.string(),
  /** Of what the agent called it with: not of what the tool made of that, which a new version may change. */
  hash: z.string(),
  /** Its result as JSON; without one, the call was begun. */
  result: z.string().optional(),
});
type Entry = z.infer<typeof Entry>;
const Line = z.union([Entry, z.object({ call: z.string(), gone: z.literal(true) })]);
type Line = z.infer<typeof Line>;

/** Work of a tool's that's going on, also after its call was answered for taking too long. */
type Work = { waitsForUser: boolean; changed: () => void; begin?: () => void; takeBack?: () => void };
const working = new AsyncLocalStorage<Work>();

const failed = (text: string): CallToolResult => ({ content: [{ type: "text", text }], isError: true });
const UNKNOWN =
  "Meatspace stopped while it was doing this, so it may have been done, whole or in part, or not at all. It wasn't done again: check before you try again.";
const NOT_KEPT = "This was done, but Meatspace restarted before you got its answer, which was too long to keep.";

/**
 * The agents' calls of tools that mustn't run twice, in `<data>/tool-calls.jsonl`. A call comes again when a server
 * takes over the holder it's open in: it's written down before it does anything, and with its result before that goes
 * to the agent. An entry goes once nobody waits for the call's answer. What was written stays when this process ends;
 * it's forced to the disk only for other machines' calls, as a machine that goes down takes its own with it.
 */
export class ToolCalls {
  private readonly file: string;
  private readonly entries = new Map<string, Entry>();
  private readonly works = new Set<Work>();
  private readonly idle = new Set<() => void>();
  private added = 0;
  private broken = false;

  constructor(dataDir: string) {
    this.file = join(dataDir, "tool-calls.jsonl");
    if (!existsSync(this.file)) return;
    for (const text of readFileSync(this.file, "utf8").split("\n")) {
      const line = parse(text);
      if (!line) continue;
      if ("gone" in line) this.entries.delete(line.call);
      else this.entries.set(line.call, line);
    }
    this.rewrite();
  }

  /** The machine's holder was attached to, and only those calls are open in it. */
  attached(host: string, open: string[]) {
    const there = new Set(open);
    for (const { call, host: on } of [...this.entries.values()]) if (on === host && !there.has(call)) this.forget(call);
  }

  /**
   * Runs a call that mustn't run twice, or gives what it came to if it ran before. `answer` makes the answer of what it
   * runs, maybe before that's over.
   */
  async once(
    { session, tool }: { session: string; tool: string },
    run: () => unknown,
    answer: (run: () => unknown) => Promise<CallToolResult>,
  ): Promise<CallToolResult> {
    const call = currentCall();
    if (!call) return answer(() => this.working(run));
    const { id, host } = call;
    const entry: Entry = { call: id, host, session, tool, hash: hashOf(call.params) };
    const before = this.entries.get(id);
    if (before) {
      this.untilOver(call);
      const same = before.host === host && before.session === session && before.tool === tool;
      if (!same || before.hash !== entry.hash || before.result === undefined) return failed(UNKNOWN);
      return before.result ? JSON.parse(before.result) : failed(NOT_KEPT);
    }
    let begun = false;
    const begin = () => {
      if (call.signal.aborted) throw call.signal.reason;
      this.write(entry);
      begun = true;
    };
    const takeBack = () => {
      this.forget(id);
      begun = false;
    };
    begin();
    this.untilOver(call);
    const result = await answer(() => this.working(run, { begin, takeBack }));
    // One the user refused never did anything, so it may as well come again.
    if (call.signal.aborted || !begun) return result;
    try {
      this.write({ ...entry, result: this.kept(host, JSON.stringify(result)) });
    } catch (e) {
      // It was done, and the agent still gets to know.
      console.error("tool calls: a result couldn't be written down:", e);
    }
    return result;
  }

  /** Runs what `finished` waits for. */
  async working<T>(run: () => T | Promise<T>, approval: Pick<Work, "begin" | "takeBack"> = {}): Promise<T> {
    const work: Work = { ...approval, waitsForUser: false, changed: () => this.changed() };
    this.works.add(work);
    try {
      return await working.run(work, async () => run());
    } finally {
      this.works.delete(work);
      this.changed();
    }
  }

  /** Resolves once nothing is being done, apart from what waits for the user, or after `ms`. */
  async finished(ms: number) {
    const timeout = AbortSignal.timeout(ms);
    while (!timeout.aborted && [...this.works].some((w) => !w.waitsForUser))
      await new Promise<void>((resolve) => {
        this.idle.add(resolve);
        timeout.addEventListener("abort", () => resolve(), { once: true });
      });
    // The last one's result is written down right after its work.
    await new Promise((resolve) => setImmediate(resolve));
  }

  private changed() {
    const waiting = [...this.idle];
    this.idle.clear();
    for (const go of waiting) go();
  }

  /** Forgets the call once nobody waits for its answer. */
  private untilOver(call: CurrentCall) {
    call.onceAnswered(() => this.forget(call.id));
    call.signal.addEventListener("abort", () => this.forget(call.id), { once: true });
  }

  /** A result as it's kept: empty if it's too much. */
  private kept(host: string, result: string) {
    let size = result.length;
    if (size > MAX_RESULT) return "";
    for (const e of this.entries.values()) if (e.host === host) size += e.result?.length ?? 0;
    return size > MAX_RESULTS ? "" : result;
  }

  private forget(call: string) {
    if (!this.entries.delete(call)) return;
    try {
      this.append({ call, gone: true });
    } catch (e) {
      console.error("tool calls: one that's over couldn't be written down:", e);
    }
  }

  private write(entry: Entry) {
    this.append(entry);
    this.entries.set(entry.call, entry);
  }

  private append(line: Line) {
    // Half a line may be there from one that failed.
    if (this.broken || this.added > MAX_ADDED) this.rewrite();
    const text = `${JSON.stringify(line)}\n`;
    this.broken = true;
    // Another machine's calls are still open there after this one lost its power, so what they began must be on the disk.
    const flush = "host" in line && !isMeatspaceHost(line.host);
    appendFileSync(this.file, text, { mode: 0o600, flush });
    this.broken = false;
    this.added += text.length;
  }

  /** Leaves out what's over. */
  private rewrite() {
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, [...this.entries.values()].map((e) => `${JSON.stringify(e)}\n`).join(""), { mode: 0o600 });
    renameSync(tmp, this.file);
    this.broken = false;
    this.added = 0;
  }
}

/**
 * Waits for the user's yes before a tool call does anything: until then it hasn't begun, and it never does if the agent
 * stops waiting for it. `ask` gets the signal of that.
 */
export async function approved(ask: (signal?: AbortSignal) => Promise<boolean>): Promise<boolean> {
  const work = working.getStore();
  const signal = currentCall()?.signal;
  if (!work) return ask(signal);
  work.takeBack?.();
  work.waitsForUser = true;
  work.changed();
  try {
    if (!(await ask(signal))) return false;
    work.begin?.();
    return true;
  } finally {
    work.waitsForUser = false;
  }
}

const hashOf = (params: unknown) =>
  createHash("sha256")
    .update(JSON.stringify(params) ?? "")
    .digest("hex");

/** The line, unless it was cut off or isn't one. */
function parse(text: string): Line | undefined {
  try {
    return Line.safeParse(JSON.parse(text)).data;
  } catch {
    return undefined;
  }
}
