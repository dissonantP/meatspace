import { Readable } from "node:stream";
import { CLIENT_COMMAND as CLIENT, type MachineCommandResult, type MachineInfo } from "@meatspace/shared";
import type { Machines } from "./machines";
import type { SharedSync } from "./shared-sync";
import { runScript } from "./update";

// The client's own commands that Meatspace runs on a machine, at the user's click, as its owner would type them there.
// What's run is fixed here; nothing of a request is part of it.

const COMMANDS = {
  text: [`${CLIENT} shared-instructions on`],
  // Code is refused unless text is on.
  code: [`${CLIENT} shared-instructions on`, `${CLIENT} shared-code on`],
  take: [`${CLIENT} shared-instructions take`],
} as const;
export type OwnerCommand = keyof typeof COMMANDS;

/** A few seconds' work, over a connection that may be slow to open. */
const RUN_MS = 60_000;
/** How long the client gets to say, or show, that it took hold: it reconnects and is sent the files. */
const TAKEN_MS = 30_000;

const NOT_RUN =
  "The command ended without running anything. If the SSH key is limited to the client, run it on the machine itself.";

export class CantRun extends Error {}

/** The commands the user runs from here, one at a time on each machine. */
export class OwnerCommands {
  private readonly running = new Set<string>();

  /** Whether one is running on the machine. */
  isRunning(name: string): boolean {
    return this.running.has(name);
  }

  constructor(
    private readonly machines: Pick<Machines, "list" | "prefixOf" | "keepAwake" | "tryNow">,
    private readonly shared: Pick<SharedSync, "state">,
    private readonly busy: (name: string) => boolean = () => false,
    private readonly times = { run: RUN_MS, taken: TAKEN_MS },
  ) {}

  async run(name: string, command: OwnerCommand): Promise<MachineCommandResult> {
    const prefix = this.machines.prefixOf(name);
    if (!prefix) throw new CantRun(`${name} has no command that reaches it`);
    if (this.running.has(name) || this.busy(name)) throw new CantRun(`something is being run on ${name} already`);
    this.running.add(name);
    try {
      const lines = COMMANDS[command];
      const shown = lines.join(" && ");
      this.machines.keepAwake(name);
      await this.machines.tryNow(name);
      const script = Readable.from([`set -e\n${lines.join("\n")}\n`]);
      const before = this.shared.state(name)?.at;
      const error = await runScript(prefix, script, { ms: this.times.run, notRun: NOT_RUN });
      console.log(`${command} on ${name}: ${error === undefined ? "ran" : "failed"}`);
      if (error !== undefined) return { command: shown, error };
      const taken = await this.until(() => this.took(name, command, before));
      if (taken) return { command: shown };
      return {
        command: shown,
        error: [
          `The command ran, but ${name} hasn't shown the change yet. Check that its client is running there.`,
          command === "take" && "It stays asked for: the files are replaced when the client next gets them.",
        ]
          .filter(Boolean)
          .join(" "),
      };
    } finally {
      this.running.delete(name);
    }
  }

  private took(name: string, command: OwnerCommand, before: string | undefined): boolean {
    const machine: MachineInfo | undefined = this.machines.list().find((m) => m.name === name);
    if (command === "text") return machine?.sharedInstructions === true;
    if (command === "code") return machine?.sharedCode === true;
    // Sent anew, with every file replaced that could be.
    const state = this.shared.state(name);
    return !!state?.at && state.at !== before && !state.error;
  }

  private async until(done: () => boolean): Promise<boolean> {
    for (const end = Date.now() + this.times.taken; ; await new Promise((r) => setTimeout(r, 250))) {
      if (done()) return true;
      if (Date.now() >= end) return false;
    }
  }
}
