import { spawn } from "node:child_process";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { z } from "zod";
import { FolderError } from "../agents/registry";
import { follow } from "../follow";
import { DocNotFoundError } from "../spaces/docs";
import type { SpaceFiles } from "../spaces/space-files";
import { ended, started } from "./processes";

/** The file in a site folder that lists its commands. */
export const COMMANDS_FILE = "commands.json";
const LIST = COMMANDS_FILE;

/** The commands a site's pages can have run on the machine its space is on, by name. */
const CommandList = z.record(
  z.string().regex(/^[\w-]+$/),
  z.strictObject({
    /** The program, a path from the space's folder or a name on the PATH, and its arguments. No shell reads it. */
    run: z.union([
      z
        .string()
        .min(1)
        .transform((s) => [s]),
      z.array(z.string()).nonempty(),
    ]),
    timeoutSeconds: z
      .number()
      .positive()
      .max(24 * 60 * 60)
      .default(600),
    /** Whether it may be started again while it runs. */
    overlap: z.boolean().default(false),
  }),
);
type Command = z.infer<typeof CommandList>[string];

/** The programs and arguments a Site's commands.json names: none if it isn't one that can be used. */
export function namedByCommands(text: string): string[] {
  try {
    return Object.values(CommandList.parse(JSON.parse(text))).flatMap((command) => command.run);
  } catch {
    return [];
  }
}

/** One line of a run's output, as it's sent to the page. Its last line is an `End`. */
type Line = { stdout: string } | { stderr: string } | End;
type End = { exit: number | null; signal?: string; timedOut?: true; error?: string };

/** The command is running already, and may not run twice at once. */
export class CommandBusyError extends Error {}

/** How much of a run's latest output is kept, for a page opened later. */
const KEPT_BYTES = 1024 * 1024;
/** Between asking a command that's out of time to end and ending it. */
const GRACE_MS = 5000;

class Run {
  readonly ended: Promise<void>;
  private kept: Uint8Array[] = [];
  private keptBytes = 0;
  private readonly readers = new Set<(chunk: Uint8Array) => void>();
  private kill: (signal: NodeJS.Signals) => void = () => undefined;

  constructor({ run, timeoutSeconds }: Command, folder: string, input: Uint8Array) {
    const [program, ...args] = run as [string, ...string[]];
    // In a process group of its own, so what it started ends with it.
    const child = spawn(program, args, { cwd: folder, detached: true, stdio: ["pipe", "pipe", "pipe"] });
    const group = child.pid && -child.pid;
    started(group);
    // With no room for more open files there's no stdout below, which fails the request; this would end the server.
    child.on("error", () => undefined);
    this.kill = (signal) => {
      try {
        if (group) process.kill(group, signal);
      } catch {
        // Already gone.
      }
    };
    for (const name of ["stdout", "stderr"] as const) {
      const text = new StringDecoder("utf8");
      child[name].on("data", (chunk: Buffer) => {
        // Empty if it's only the start of a letter.
        const said = text.write(chunk);
        if (said) this.say({ [name]: said } as Line);
      });
    }
    // One that ends without reading its input.
    child.stdin.on("error", () => undefined);
    child.stdin.end(input);
    let timedOut = false;
    const late = setTimeout(() => {
      timedOut = true;
      this.kill("SIGTERM");
      setTimeout(() => this.kill("SIGKILL"), GRACE_MS).unref();
    }, timeoutSeconds * 1000);
    this.ended = new Promise((resolve) => {
      const end = (how: End) => {
        clearTimeout(late);
        this.say({ ...how, ...(timedOut && { timedOut }) });
        resolve();
      };
      child.once("error", (e) => end({ exit: null, error: e.message }));
      child.once("exit", (exit, signal) => {
        // What it left running goes too, or its output would never end.
        this.kill("SIGKILL");
        ended(group);
        // Something that left the group can still hold the output open.
        setTimeout(() => {
          child.stdout.destroy();
          child.stderr.destroy();
        }, GRACE_MS).unref();
        child.once("close", () => end({ exit, ...(signal && { signal }) }));
      });
    });
  }

  private say(line: Line) {
    const chunk = Buffer.from(`${JSON.stringify(line)}\n`);
    this.kept.push(chunk);
    this.keptBytes += chunk.length;
    while (this.keptBytes > KEPT_BYTES && this.kept.length > 1) this.keptBytes -= this.kept.shift()?.length ?? 0;
    for (const read of this.readers) read(chunk);
  }

  output(): ReadableStream<Uint8Array> {
    return follow((onData) => {
      for (const chunk of this.kept) onData(chunk);
      this.readers.add(onData);
      return () => this.readers.delete(onData);
    }, this.ended);
  }

  stop() {
    this.kill("SIGKILL");
  }
}

/** The latest run of each command here, by the site's folder and its name. */
const latest = new Map<string, Run>();
/** Every run that hasn't ended, an earlier one of a command that overlaps too. */
const running = new Set<Run>();
process.on("exit", stopCommands);

/** Ends every command running here, and forgets what they said. */
export function stopCommands() {
  for (const run of running) run.stop();
  latest.clear();
}

/** The commands of the site in the folder `site` of the space whose folder is `root`, on this machine. */
export function siteCommands(files: SpaceFiles, root: string, site: string) {
  const keyOf = (name: string) => JSON.stringify([root, site, name]);

  async function find(name: string): Promise<Command> {
    const text = await files.readText(`${site}/${LIST}`).catch((e) => {
      if (e instanceof DocNotFoundError) return "{}";
      throw e;
    });
    let list: z.infer<typeof CommandList>;
    try {
      list = CommandList.parse(JSON.parse(text));
    } catch (e) {
      const why = e instanceof z.ZodError ? z.prettifyError(e) : (e as Error).message;
      throw new FolderError(`${join(site, LIST)} can't be used: ${why}`);
    }
    const command = Object.hasOwn(list, name) ? list[name] : undefined;
    if (!command) throw new DocNotFoundError(`${join(site, LIST)} has no command ${name}`);
    return command;
  }

  return {
    /** Runs the command with `input` on its stdin; its output, as lines of JSON. It goes on if nobody reads that. */
    async start(name: string, input: Uint8Array): Promise<ReadableStream<Uint8Array>> {
      const command = await find(name);
      const before = latest.get(keyOf(name));
      if (!command.overlap && before && running.has(before)) throw new CommandBusyError(`${name} is already running`);
      const run = new Run(command, root, input);
      latest.set(keyOf(name), run);
      running.add(run);
      void run.ended.then(() => running.delete(run));
      return run.output();
    },
    /** The output of its latest run, from as far back as it's kept, and on until it ends. */
    latest(name: string): ReadableStream<Uint8Array> {
      const run = latest.get(keyOf(name));
      if (!run) throw new DocNotFoundError(`${name} hasn't run yet, or not since a restart`);
      return run.output();
    },
  };
}
