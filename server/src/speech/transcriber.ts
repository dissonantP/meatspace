import { type ChildProcess, fork } from "node:child_process";
import { existsSync } from "node:fs";
import { setPriority } from "node:os";
import { join } from "node:path";

/** The worker is dropped, and its memory (about 1 GB) with it, after this long without speech. */
const IDLE_MS = 10 * 60_000;
/** A recording that takes longer than this to turn into text has failed. */
const TIMEOUT_MS = 3 * 60_000;

type Reply = { ready?: true; id?: number; text?: string; error?: string };

/** Speech to text on this machine, for conversation mode: a worker process, started on the first use. */
export class Transcriber {
  private worker?: ChildProcess;
  private next = 0;
  private readonly waiting = new Map<number, { done: (text: string) => void; failed: (e: Error) => void }>();
  private idle?: NodeJS.Timeout;
  private ready = false;

  constructor(
    /** Where scripts/install-speech.sh put the engine and model. */
    private readonly dir: string,
    private readonly script: string,
  ) {}

  /** Whether speech recognition is installed. */
  available() {
    return (
      existsSync(join(this.dir, "node_modules", "sherpa-onnx-node")) &&
      existsSync(join(this.dir, "model", "tokens.txt"))
    );
  }

  /** Whether the model is in memory, so a recording needn't wait for it. */
  loaded() {
    return !!this.worker && this.ready;
  }

  /** Loads the model ahead of the first recording, which takes some seconds. */
  warm() {
    if (this.available()) this.start();
  }

  /** `pcm` is 16 kHz mono, 16-bit. */
  transcribe(pcm: Uint8Array): Promise<string> {
    const worker = this.start();
    const id = this.next++;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => this.stop(new Error("speech recognition timed out")), TIMEOUT_MS);
      const settle = () => {
        clearTimeout(timeout);
        this.waiting.delete(id);
        this.restIfIdle();
      };
      this.waiting.set(id, {
        done: (text) => {
          settle();
          resolve(text);
        },
        failed: (e) => {
          settle();
          reject(e);
        },
      });
      // Queued by the channel until the worker has loaded.
      worker.send({ id, pcm }, (e) => e && this.waiting.get(id)?.failed(e));
    });
  }

  stop(why = new Error("speech recognition stopped")) {
    clearTimeout(this.idle);
    const worker = this.worker;
    this.worker = undefined;
    worker?.kill();
    for (const { failed } of [...this.waiting.values()]) failed(why);
  }

  private start(): ChildProcess {
    if (this.worker) {
      this.restIfIdle();
      return this.worker;
    }
    const lib = join(this.dir, "node_modules", `sherpa-onnx-${process.platform}-${process.arch}`);
    const worker = fork(this.script, [], {
      serialization: "advanced",
      execArgv: [],
      env: { PATH: process.env.PATH, MEATSPACE_SPEECH_DIR: this.dir, LD_LIBRARY_PATH: lib },
      stdio: ["ignore", "inherit", "inherit", "ipc"],
    });
    this.worker = worker;
    this.ready = false;
    // Behind everything else on the machine.
    try {
      if (worker.pid) setPriority(worker.pid, 10);
    } catch {}
    worker.on("message", ({ ready, id, text, error }: Reply) => {
      if (ready && this.worker === worker) this.ready = true;
      if (id === undefined) return;
      if (error === undefined) this.waiting.get(id)?.done(text ?? "");
      else this.waiting.get(id)?.failed(new Error(error));
    });
    const gone = () => {
      if (this.worker === worker) this.stop(new Error("speech recognition stopped unexpectedly"));
    };
    worker.on("error", gone);
    worker.on("exit", gone);
    this.restIfIdle();
    return worker;
  }

  private restIfIdle() {
    clearTimeout(this.idle);
    this.idle = setTimeout(() => {
      if (this.waiting.size) this.restIfIdle();
      else this.stop();
    }, IDLE_MS);
    this.idle.unref();
  }
}
