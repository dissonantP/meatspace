import { SystemLoad } from "@meatspace/shared";
import type { HostWork } from "../hosts/work";
import type { SpaceFiles } from "../spaces/space-files";
import { COMMAND_LIMITS, type CommandRequest, CommandResult } from "./commands-api";
import { AnswerError, type AnswerLimits, DisconnectedError, readAnswer } from "./link";
import type { Machines } from "./machines";
import { type Api, asHere, errorOf, FILES, type MachineRecords, type Outcome, RECORDS, WORK } from "./work-api";

/** A folder's docs or a file's text, and a worktree of a big repo. */
const LIMITS: AnswerLimits = { bytes: 64 * 1024 * 1024, ms: 5 * 60_000 };

/** The docs of every space there, which pages about other spaces wait for: a machine that takes longer is left out. */
const DOCS: AnswerLimits = { ...LIMITS, ms: 5000 };

/** `calls` as functions that ask the machine's client at `path`, with `first` before the arguments. */
function asking<T extends typeof FILES | typeof WORK | typeof RECORDS>(
  machines: Machines,
  machine: string,
  calls: T,
  path: string,
  first: unknown[] = [],
  limits: Partial<Record<string, AnswerLimits>> = {},
): Api<T> {
  const ask = ([name, { result }]: [string, (typeof FILES)["docTree"]]) => [
    name,
    (...args: unknown[]) => {
      // An argument left out isn't there, where JSON would have a null.
      while (args.length && args.at(-1) === undefined) args.pop();
      const init = { method: "POST", body: JSON.stringify([...first, ...args]) };
      return asHere(machines.ask(machine, `${path}/${name}`, result, init, limits[name] ?? LIMITS));
    },
  ];
  return Object.fromEntries((Object.entries(calls) as [string, (typeof FILES)["docTree"]][]).map(ask)) as Api<T>;
}

/** The load, which the bar asks for again every few seconds. */
const LOAD: AnswerLimits = { bytes: 256 * 1024, ms: 4000 };

/** Ids, short texts and numbers, some of it polled. */
const RECORD_LIMITS: AnswerLimits = { bytes: 4 * 1024 * 1024, ms: 60_000 };

/** What the agent CLIs on a machine keep about their sessions, as its client says. */
export const machineRecords = (machines: Machines, name: string): MachineRecords =>
  asking(machines, name, RECORDS, "/work/records", [], {
    ...Object.fromEntries(Object.keys(RECORDS).map((call) => [call, RECORD_LIMITS])),
    // Its first look goes through every transcript of the week.
    tokensUsed: { ...RECORD_LIMITS, ms: LIMITS.ms },
  });

/** What the machine answered for each of `asked`. */
function forEach<T>(asked: unknown[], outcomes: Outcome<T>[]): (T | Error)[] {
  if (outcomes.length !== asked.length) throw new Error(`asked for ${asked.length} folders, got ${outcomes.length}`);
  return outcomes.map((o) => ("ok" in o ? o.ok : errorOf(o)));
}

/** What Meatspace does on a machine through its client. */
export function machineWork(machines: Machines, name: string): HostWork {
  const ask = asking(machines, name, WORK, "/work", [], { docTrees: DOCS, readDocs: DOCS });
  const files = (root: string): SpaceFiles => ({
    remote: { work, root },
    ...asking(machines, name, FILES, "/work/files", [root]),
    async fileResponse(path, method, headers, follow) {
      const query = new URLSearchParams({ root, path, ...(follow && { follow: "true" }) });
      const res = await machines.fetch(name, `/work/file?${query}`, { method });
      if (!res.ok) await asHere(readAnswer(res, path));
      const length = Number(res.headers.get("content-length"));
      if (!Number.isSafeInteger(length) || length < 0) throw new Error(`${name} didn't say how long ${path} is`);
      const all = { ...headers, "content-length": String(length), "x-content-type-options": "nosniff" };
      return new Response(res.body?.pipeThrough(exactly(length)) ?? null, { headers: all });
    },
  });
  const work: HostWork = {
    ...ask,
    files,
    docTrees: async (roots) => forEach(roots, await ask.docTrees(roots)),
    readDocs: async (folders) => forEach(folders, await ask.readDocs(folders)),
    // The roots are the client's own to know.
    listFolders: (_, path) => ask.listFolders(path),
    sites: "there",
    run: async ({ command, cwd, timeoutMs, signal }) => {
      const body = JSON.stringify({ command, cwd, timeoutMs } satisfies CommandRequest);
      return machines.ask(name, "/commands", CommandResult, { method: "POST", body, signal }, COMMAND_LIMITS);
    },
    load: (programs) => machines.ask(name, `/system${programs ? "?programs" : ""}`, SystemLoad, undefined, LOAD),
    shell: async (cwd) => ({ cwd, machine: { name } }),
    login: (cli) => ({ cwd: "~", machine: { name, login: cli } }),
    accounts: {
      // A client from before accounts doesn't know the request.
      list: () =>
        ask.accountsList().catch((e) => {
          if (!(e instanceof AnswerError && e.status === 404)) throw e;
          return { unsupported: "Update Meatspace's client", accounts: [] };
        }),
      switch: (id) => ask.accountsSwitch(id),
      remove: (id) => ask.accountsRemove(id),
      add: async () => ({ cwd: "~", machine: { name, addAccount: true } }),
    },
  };
  return work;
}

/** Passes on `length` bytes: any other number would leave the browser reading one answer as part of another. */
function exactly(length: number) {
  let left = length;
  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, out) {
      left -= chunk.length;
      if (left < 0) out.error(new DisconnectedError("the file is longer than the machine said"));
      else out.enqueue(chunk);
    },
    flush(out) {
      if (left > 0) out.error(new DisconnectedError("the file is shorter than the machine said"));
    },
  });
}
