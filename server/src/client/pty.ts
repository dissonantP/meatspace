import { type ChildProcessWithoutNullStreams, execFile, spawn } from "node:child_process";
import { platform, userInfo } from "node:os";
import { quote } from "../agents/host-exec";

// A terminal without a native module: `script`, which Linux and macOS both have, gives a program one, and `stty` sets
// its size.

/** The first line of its output says where the terminal is. */
const TTY_MARK = "meatspace-tty ";

/** How much of its latest output a terminal keeps, to show whoever opens it. */
const KEPT_BYTES = 256 * 1024;

// biome-ignore lint/suspicious/noControlCharactersInRegex: an escape sequence is what's looked for.
const FULL_SCREEN = /\x1b\[\?(?:1049|1047|47)([hl])/g;

export type Size = { cols: number; rows: number };

/** The command line that gives `program`, a line for `sh`, a terminal. */
function inTerminal(program: string): string[] {
  // Util-linux's takes the command as one word for $SHELL, macOS's as words to run.
  return platform() === "linux"
    ? ["script", "-qfc", program, "/dev/null"]
    : ["script", "-q", "/dev/null", "sh", "-c", program];
}

/** One program in a terminal here, and its latest output. */
export class Pty {
  readonly ended: Promise<void>;
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly viewers = new Set<(chunk: Uint8Array) => void>();
  private kept: Buffer[] = [];
  private keptBytes = 0;
  /** Its first line, until that's whole; then where the terminal is. */
  private first: Buffer | undefined = Buffer.alloc(0);
  private tty: string | undefined;
  private ready: () => void = () => undefined;
  /** Until then what's typed would be echoed into its first line. */
  private readonly started = new Promise<void>((resolve) => {
    this.ready = resolve;
  });
  private sizing: Promise<void> = Promise.resolve();
  /** A program that draws the whole screen (an editor, say) is showing. */
  private fullScreen = false;

  /** `program`: a line for `sh`; without one, the account's own shell, as when logging in. */
  constructor(
    cwd: string,
    program?: string,
    public size: Size = { cols: 80, rows: 24 },
  ) {
    const shell = userInfo().shell || "/bin/sh";
    const run = program ?? `exec ${quote(shell)} -l`;
    const line = `stty cols ${size.cols} rows ${size.rows}; printf '${TTY_MARK}%s\\n' "$(tty)"; SHELL=${quote(shell)}; export SHELL; ${run}`;
    const [command, ...args] = inTerminal(line) as [string, ...string[]];
    const env = { ...process.env, SHELL: "/bin/sh", TERM: "xterm-256color" };
    this.child = spawn(command, args, { cwd, env });
    this.child.stdout.on("data", (chunk: Buffer) => this.take(chunk));
    this.child.stderr.on("data", (chunk: Buffer) => this.take(chunk));
    // A key typed as it ends.
    this.child.stdin.on("error", () => undefined);
    this.ended = new Promise((resolve) => {
      this.child.once("error", (e) => {
        this.give(Buffer.from(`${e.message}\r\n`));
        resolve();
      });
      this.child.once("exit", () => resolve());
    });
  }

  get pid() {
    return this.child.pid;
  }

  private take(chunk: Buffer) {
    if (this.first === undefined) return this.give(chunk);
    const all = Buffer.concat([this.first, chunk]);
    const end = all.indexOf(10);
    if (end < 0) {
      this.first = all;
      return;
    }
    this.first = undefined;
    this.ready();
    const line = all.subarray(0, end).toString().trim();
    const at = line.startsWith(TTY_MARK) ? line.slice(TTY_MARK.length) : "";
    if (!at.startsWith("/dev/")) return this.give(all);
    this.tty = at;
    this.applySize();
    if (end + 1 < all.length) this.give(all.subarray(end + 1));
  }

  private give(chunk: Buffer) {
    for (const [, on] of chunk.toString("latin1").matchAll(FULL_SCREEN)) this.fullScreen = on === "h";
    this.kept.push(chunk);
    this.keptBytes += chunk.length;
    while (this.keptBytes - (this.kept[0]?.length ?? 0) >= KEPT_BYTES) this.keptBytes -= this.kept.shift()?.length ?? 0;
    for (const view of this.viewers) view(chunk);
  }

  /** Calls `onData` with what's on the screen now, and then with all that comes, until the returned function is called. */
  view(onData: (chunk: Uint8Array) => void): () => void {
    onData(Buffer.concat([Buffer.from("\x1bc"), ...this.kept]));
    this.viewers.add(onData);
    // A full screen is drawn in pieces, some of them long gone: a change of size has the program draw it again.
    if (this.fullScreen) this.redraw();
    return () => this.viewers.delete(onData);
  }

  async write(bytes: Uint8Array): Promise<void> {
    await Promise.race([this.started, this.ended]);
    return new Promise((resolve) => {
      if (this.child.stdin.writable) this.child.stdin.write(bytes, () => resolve());
      else resolve();
    });
  }

  resize(size: Size) {
    if (size.cols === this.size.cols && size.rows === this.size.rows) return;
    this.size = size;
    this.applySize();
  }

  private redraw() {
    this.applySize({ ...this.size, rows: Math.max(1, this.size.rows - 1) });
    setTimeout(() => this.applySize(), 50).unref();
  }

  /** One at a time, so the last size asked for is the one it has. */
  private applySize({ cols, rows } = this.size) {
    const { tty } = this;
    if (!tty) return;
    const args = [platform() === "linux" ? "-F" : "-f", tty, "cols", String(cols), "rows", String(rows)];
    // Its own failure is a terminal that has just ended.
    this.sizing = this.sizing.then(() => new Promise((done) => execFile("stty", args, () => done())));
  }

  /** Ends it, with whatever runs in it. */
  kill() {
    // Nothing to save: with `script` gone the terminal closes, which is what ends the rest.
    this.child.kill("SIGKILL");
  }
}
