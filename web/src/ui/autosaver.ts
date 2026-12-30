import { errorText, isUnreachable } from "../api";
/**
 * Where an autosaved value is: saved, being saved (an edit waiting to go counts), held back as
 * invalid, or not saved and why. `untouched` is before any edit since it loaded.
 */
export type SaveState = { saving: boolean; held?: boolean; error?: string; untouched?: boolean };

/** How long typing pauses before an edit is saved. */
const PAUSE_MS = 600;
/** How long after a save that didn't get there it's tried again. */
export const RETRY_MS = 5000;

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Saves edits a moment after they stop, one save at a time, with no React in it. `reset` sets what's
 * stored (a load), `edit` reports each new value, `flush` saves a waiting edit at once.
 */
export class Autosaver<T> {
  private stored: T | undefined;
  private latest: { value: T; valid: boolean } | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private inFlight: Promise<void> | undefined;
  private error: string | undefined;
  private edited = false;

  constructor(
    private readonly save: (value: T) => Promise<void>,
    private readonly onState: (state: SaveState) => void,
    private readonly pauseMs = PAUSE_MS,
  ) {}

  /** Whether a save is under way or one is still to be tried. */
  get pending() {
    return !!this.timer || !!this.inFlight;
  }

  /** Why the latest edit isn't stored, if its save failed. */
  get failed() {
    return this.unsaved ? this.error : undefined;
  }

  /** The latest edit. */
  get value() {
    return this.latest?.value;
  }

  /** `value` is what's stored now (just loaded): nothing is waiting. */
  reset(value: T) {
    this.cancel();
    this.stored = value;
    this.latest = undefined;
    this.error = undefined;
    this.edited = false;
    this.report();
  }

  edit(value: T, valid: boolean) {
    this.latest = { value, valid };
    // Why the last save failed was about another value: one held back now is just Not saved.
    if (!valid) this.error = undefined;
    this.edited = true;
    this.cancel();
    if (this.waiting()) this.timer = setTimeout(() => void this.run(), this.pauseMs);
    this.report();
  }

  /** Saves a waiting edit now; resolves once nothing is being saved. */
  async flush() {
    if (this.timer) {
      this.cancel();
      await this.run();
    }
    while (this.inFlight) await this.inFlight;
  }

  /** Whether an edit isn't stored: waiting, being saved, held back or failed. */
  get unsaved() {
    return !!this.latest && !same(this.latest.value, this.stored);
  }

  /** An edit that's valid and not what's stored. */
  private waiting() {
    return !!this.latest?.valid && !same(this.latest.value, this.stored);
  }

  private cancel() {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  private async run() {
    this.timer = undefined;
    // One at a time: when this save ends, it saves again if more has changed.
    if (this.inFlight || !this.latest || !this.waiting()) return;
    const { value } = this.latest;
    this.inFlight = this.save(value).then(
      () => {
        this.stored = value;
        this.error = undefined;
      },
      (e) => {
        this.error = errorText(e);
        // Also with the editor gone meanwhile, so what was typed isn't lost.
        if (isUnreachable(e) && !this.timer) this.timer = setTimeout(() => void this.run(), RETRY_MS);
      },
    );
    await this.inFlight;
    this.inFlight = undefined;
    if (!this.error && this.waiting()) await this.run();
    this.report();
  }

  private report() {
    const saving = !!this.inFlight || (this.waiting() && !this.error) || !!this.timer;
    const held = !!this.latest && !this.latest.valid && !same(this.latest.value, this.stored);
    this.onState({
      saving,
      ...(held && { held }),
      ...(this.error && { error: this.error }),
      ...(!this.edited && { untouched: true }),
    });
  }
}
