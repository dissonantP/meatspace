import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import type { ExchangeTiming } from "@meatspace/shared";

/** Conversation mode's timings, a JSON line per exchange, dated on this machine's clock. */
export class TimingLog {
  constructor(private readonly file: string) {}

  /** A line that can't be written is only logged: a conversation never fails over its timings. */
  async add(timing: ExchangeTiming) {
    try {
      await mkdir(dirname(this.file), { recursive: true });
      await appendFile(this.file, `${JSON.stringify({ at: new Date().toISOString(), ...timing })}\n`, { mode: 0o600 });
    } catch (e) {
      console.error("speech timings:", e);
    }
  }
}
