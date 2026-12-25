import type { ExchangeTiming, QuestionAnswer, WaitingRequest } from "@meatspace/shared";
import type { Recording } from "./recorder";
import { FIRST, hear, prompt, type Step } from "./requests";
import type { Spoken } from "./speech";
import { Take, type Transcript } from "./take";
import { Timing } from "./timing";

/** What conversation mode needs of the browser and the server. */
export type Io = {
  say: (text: string, started?: () => void) => Promise<Spoken>;
  hush: () => void;
  chime: () => void;
  record: (lost: () => void, heard: (samples: Int16Array) => void) => Promise<Recording>;
  /** Why `record` failed, in words. */
  microphoneProblem: (e: unknown) => string;
  transcribe: (pcm: Int16Array) => Promise<Transcript>;
  /** Keeps an exchange's times. */
  timed: (timing: Omit<ExchangeTiming, "space">) => void;
  send: (text: string) => Promise<void>;
  answerPermission: (requestId: string, optionId: string) => Promise<unknown>;
  answerQuestion: (requestId: string, answer: QuestionAnswer) => Promise<unknown>;
};

/** How the chat stands. */
export type Seen = {
  /** The turn isn't over: it runs, or messages wait for it. */
  busy: boolean;
  /** Background work or subagents are running, which will have more to say. */
  background: boolean;
  /** Changes when a turn starts. */
  turn?: string;
  /** Changes when the agent starts writing a message. */
  writing?: string;
  model?: string;
  effort?: string;
  /** The next message goes at low effort. */
  fast?: boolean;
  /** The permission or question the agent waits on. */
  request?: WaitingRequest;
  /** Why the microphone shouldn't open by itself: the agent can't take a message. */
  stuck: boolean;
  /** Everything to be read out since the mode opened, oldest first. */
  news: { id: string; text: string; reply?: boolean }[];
  /** What's wrong now; each is said when it starts, and again if it comes back. */
  troubles?: { id: string; text: string }[];
};

export type Phase = "waiting" | "speaking" | "starting" | "listening" | "interrupted" | "transcribing" | "failed";

export type View = {
  phase: Phase;
  /** The microphone waits for a tap. */
  paused: boolean;
  /** Something else took the audio, so the reading waits for a tap. */
  held: boolean;
  /** What you last said, as recognized. */
  heard?: string;
  /** What's being read. */
  saying?: string;
  /** A tap while reading won't open the microphone: it does nothing (`locked`) or goes to a request (`skip`). */
  tap?: "locked" | "skip";
  /** Why it failed. */
  problem?: string;
  background: boolean;
  busy: boolean;
  asking: boolean;
  /** The request waiting on your answer, as it was read out. */
  ask?: string;
  /** There's a reply to read again. */
  replied: boolean;
  /** The last exchange's times. */
  times?: Omit<ExchangeTiming, "space">;
};

/** How long everything must have been over before the microphone opens: turns can follow each other. */
export const SETTLE_MS = 1500;
/** A sent message whose turn hasn't shown by now is said to be waiting. */
export const START_MS = 30_000;
/** Less than this much speech (16 kHz) is a tap by mistake. */
const SHORTEST = 16_000 / 3;

/**
 * Conversation mode's turns: reads out what's new, opens the microphone once the agent is done (or
 * asks something), and sends what you said as your message or your answer.
 */
export class Conversation {
  private seen: Seen = { busy: false, background: false, stuck: false, news: [] };
  private phase: Phase = "waiting";
  /** The microphone stays shut until a tap. */
  private paused = false;
  /** The reading waits for a tap: something else took the audio. */
  private held = false;
  /** What's to be read; `ask` marks a request's prompt. */
  private queue: { text: string; ask?: string; reply?: boolean }[] = [];
  /** The request whose prompt has been read to the end: only that one can be answered. */
  private told?: string;
  /** What you'd recorded when a request cut in, for the next message. */
  private draft: Take;
  /** An answer or message is on its way to the server, past cancelling. */
  private posting = false;
  private away = false;
  /** Set aside while its settings are open. */
  private parked = false;
  /** What's being read, to take up again. */
  private current?: { text: string; ask?: string; reply?: boolean };
  private saidBackground = false;
  private troubled = new Set<string>();
  private side: Promise<unknown> = Promise.resolve();
  private round = 0;
  private late?: ReturnType<typeof setTimeout>;
  private readonly read = new Set<string>();
  private lastReply?: string;
  private recording?: Recording;
  /** What's recorded of the message so far, over interruptions. */
  private take: Take;
  private step: Step = FIRST;
  private asked?: string;
  private readonly answered = new Set<string>();
  /** The request the recording answers, rather than being a message. */
  private answering?: string;
  /** Sent, and its turn not seen to start yet. */
  private awaiting?: { turn?: string };
  private retry?: () => void;
  private problem?: string;
  private heard?: string;
  private saying?: string;
  private settle?: ReturnType<typeof setTimeout>;
  /** Bumped by whatever makes the work under way stale. */
  private op = 0;
  private closed = false;
  private readonly timing: Timing;
  private shown?: string;

  constructor(
    private readonly io: Io,
    private readonly changed: (view: View) => void,
  ) {
    this.timing = new Timing((line) => io.timed(line));
    this.take = this.blank();
    this.draft = this.blank();
  }

  private blank() {
    return new Take((pcm) => this.io.transcribe(pcm));
  }

  view(): View {
    const request = this.open();
    return {
      phase: this.phase,
      paused: this.paused || this.held,
      held: this.held,
      heard: this.heard,
      saying: this.saying,
      tap: this.tapWhileReading(),
      problem: this.problem,
      background: this.seen.background,
      busy: this.seen.busy || !!this.awaiting,
      asking: !!request,
      ask: request && prompt(request, this.step),
      replied: !!this.lastReply,
      times: this.timing.last,
    };
  }

  /** As `skip` goes about it: a request is read first, and a permission to its end. */
  private tapWhileReading(): View["tap"] {
    const asking = this.open();
    if (this.phase !== "speaking" || !asking || this.told === asking.requestId) return undefined;
    if (this.saying !== prompt(asking, this.step)) return "skip";
    return asking.kind === "permission" ? "locked" : undefined;
  }

  observe(seen: Seen) {
    if (this.closed) return;
    const newTurn = seen.turn !== this.seen.turn;
    this.seen = seen;
    if (this.awaiting && (seen.busy || seen.turn !== this.awaiting.turn)) this.started();
    this.timing.observe(seen, this.open());
    const fresh: { text: string; reply?: boolean }[] = [];
    for (const item of seen.news) {
      if (this.read.has(item.id)) continue;
      this.read.add(item.id);
      fresh.push({ text: item.text, reply: item.reply });
      if (item.reply) {
        this.lastReply = item.text;
        this.started();
        this.timing.reply();
      }
    }
    const troubles = seen.troubles ?? [];
    fresh.push(...troubles.filter((t) => !this.troubled.has(t.id)).map(({ text }) => ({ text })));
    this.troubled = new Set(troubles.map((t) => t.id));
    // Ahead of a request's prompt, which is the last thing said before the microphone opens.
    const asks = this.queue.findIndex((q) => q.ask);
    this.queue.splice(asks < 0 ? this.queue.length : asks, 0, ...fresh);
    // What the agent does next is heard of, whatever was cancelled before.
    if (newTurn) {
      this.paused = false;
      this.saidBackground = false;
    }
    if (!seen.busy && seen.background && !this.saidBackground && !this.open()) {
      this.saidBackground = true;
      this.queue.push({ text: "Background work is still running. Tap to talk." });
    }
    // A tone, while the microphone is open, for what will be read after.
    if (fresh.length && this.phase === "listening") this.io.chime();
    this.ask();
    if (this.phase === "failed" || this.phase === "interrupted") this.aside();
    this.pump();
  }

  private started() {
    this.awaiting = undefined;
    clearTimeout(this.late);
  }

  /** Waits for the sent turn to show, and says so if it doesn't. */
  private expect() {
    this.awaiting = { turn: this.seen.turn };
    clearTimeout(this.late);
    this.late = setTimeout(() => {
      this.awaiting = undefined;
      this.queue.push({ text: "The agent hasn't started on that yet." });
      this.pump();
    }, START_MS);
  }

  /** Reads news without leaving a failed or interrupted message. */
  private aside() {
    if (this.parked) return;
    const round = this.round;
    for (const { text } of this.queue.filter((q) => !q.ask))
      this.side = this.side.then(() => (round === this.round ? this.io.say(text) : undefined));
    this.queue = this.queue.filter((q) => q.ask);
  }

  /** Stops what's being said, and drops what was waiting to be said aside. */
  private quiet() {
    this.round++;
    this.io.hush();
  }

  /** Says something about what a button did, without leaving what's under way. */
  notice(text: string) {
    // Never into an open microphone: it would be taken for your words.
    if (this.phase === "listening" || this.phase === "starting") return this.io.chime();
    this.queue.unshift({ text });
    if (this.phase === "waiting") this.pump();
    else if (this.phase !== "speaking") this.aside();
  }

  /** The page was hidden (a call, another app) or shown again. Nothing opens the microphone while it's hidden. */
  hidden(away: boolean) {
    this.away = away;
    if (!away) {
      this.held = false;
      return this.pump();
    }
    this.wait(false);
    if (this.phase === "listening") return void this.interrupt();
    if (this.phase === "starting") {
      this.op++;
      this.set("waiting");
    }
  }

  /** Nothing is read and the microphone stays shut while parked; what's cut off is read again after. */
  park(on: boolean) {
    this.parked = on;
    if (!on) return this.pump();
    this.wait(false);
    // Whatever is being said, aside or not.
    this.quiet();
    if (this.phase === "listening") return void this.interrupt();
    if (this.phase === "speaking") {
      this.stopReading();
      if (this.current) this.queue.unshift(this.current);
    } else if (this.phase !== "starting") return;
    else this.op++;
    this.set("waiting");
  }

  /** The big button. */
  tap() {
    if (this.closed) return;
    switch (this.phase) {
      case "listening":
        return void this.finish();
      case "failed":
        return this.retry?.();
      case "interrupted":
        return void this.listen(true);
      case "speaking":
        return this.skip();
      case "waiting":
        if (this.held) {
          this.held = false;
          return this.pump();
        }
        return void this.listen(true);
      default:
    }
  }

  /** Cuts off the reading to talk. A request is still read first, and a permission to its end. */
  private skip() {
    const asking = this.open();
    if (asking && this.told !== asking.requestId) {
      // Already being read: let a question be answered early, never a permission.
      if (this.saying === prompt(asking, this.step)) {
        if (asking.kind === "permission") return;
        this.told = asking.requestId;
      } else {
        this.stopReading();
        this.queue = this.queue.filter((q) => q.ask);
        this.phase = "waiting";
        return this.pump();
      }
    }
    this.stopReading();
    this.queue = [];
    void this.listen(true);
  }

  /** Throws away what you're saying, or what just failed; the microphone then waits for a tap. */
  cancel() {
    if (this.posting) {
      this.queue.push({ text: "Too late to cancel: it was already sent." });
      return this.aside();
    }
    this.stopReading();
    this.drop();
    this.timing.unsent();
    this.draft.drop();
    this.draft = this.blank();
    this.queue = [{ text: "Cancelled." }];
    this.paused = true;
    this.held = false;
    this.set("waiting");
    this.pump();
  }

  repeat() {
    if (!this.lastReply || (this.phase !== "waiting" && this.phase !== "speaking")) return;
    this.stopReading();
    this.wait(false);
    this.queue = [{ text: this.lastReply }, ...this.queue.filter((q) => q.text !== this.lastReply)];
    this.held = false;
    this.phase = "waiting";
    this.pump();
  }

  /** The microphone was taken, or the page hidden. */
  async interrupt() {
    if (this.phase !== "listening") return;
    const op = ++this.op;
    this.set("interrupted");
    await this.keep();
    if (op === this.op && !this.parked) void this.io.say("Recording interrupted. Tap to go on talking.");
  }

  close() {
    this.stopReading();
    this.drop();
    this.timing.end("closed");
    clearTimeout(this.late);
    this.closed = true;
  }

  private stopReading() {
    this.op++;
    this.saying = undefined;
    this.quiet();
  }

  /** Lets go of the microphone and of what was recorded or failed. */
  private drop() {
    this.op++;
    this.wait(false);
    void this.recording?.stop().catch(() => {});
    this.recording = undefined;
    this.take.drop();
    this.take = this.blank();
    this.retry = undefined;
    this.problem = undefined;
    this.answering = undefined;
  }

  private set(phase: Phase) {
    this.phase = phase;
    if (this.closed) return;
    // Only what differs is passed on: a redraw brings the chat round to `observe` again, without end.
    const view = this.view();
    const shown = JSON.stringify(view);
    if (shown === this.shown) return;
    this.shown = shown;
    this.changed(view);
  }

  private open(): WaitingRequest | undefined {
    const { request } = this.seen;
    return request && !this.answered.has(request.requestId) ? request : undefined;
  }

  /** Reads out a request when it first shows, and gives up on one answered elsewhere. */
  private ask() {
    const request = this.open();
    if (this.answering && this.answering !== request?.requestId && this.phase !== "transcribing") {
      this.drop();
      this.phase = "waiting";
    }
    if (!request || this.asked === request.requestId) return;
    this.asked = request.requestId;
    this.step = FIRST;
    this.paused = false;
    this.queue.push({ text: prompt(request, this.step), ask: request.requestId });
    // It cuts into a message you're saying, which goes on after.
    if (this.phase === "listening" && !this.answering) void this.setAside();
  }

  private async setAside() {
    const op = ++this.op;
    this.phase = "starting";
    await this.keep();
    if (op !== this.op) return;
    this.draft = this.take;
    this.take = this.blank();
    this.phase = "waiting";
    this.pump();
  }

  private pump() {
    if (this.phase !== "waiting" || this.held || this.parked) {
      this.wait(false);
      return this.set(this.phase);
    }
    const next = this.queue.shift();
    if (next !== undefined) {
      this.wait(false);
      return void this.speak(next);
    }
    const { busy, background, stuck } = this.seen;
    const over = !busy && !background && !stuck && !this.awaiting;
    this.wait(!this.paused && !this.away && (!!this.open() || over));
    this.set("waiting");
  }

  /** Counts down to opening the microphone, while `due`; more news of the same doesn't start it over. */
  private wait(due: boolean) {
    if (!due) {
      clearTimeout(this.settle);
      this.settle = undefined;
    } else
      this.settle ??= setTimeout(
        () => {
          this.settle = undefined;
          void this.listen();
        },
        this.open() ? 0 : SETTLE_MS,
      );
  }

  private async speak({ text, ask, reply }: { text: string; ask?: string; reply?: boolean }) {
    const op = ++this.op;
    this.saying = text;
    this.current = { text, ask, reply };
    this.set("speaking");
    const started = () => this.timing.mark("reading");
    const how = await (reply ? this.io.say(text, started) : this.io.say(text));
    if (op !== this.op) return;
    this.saying = undefined;
    if (how === "interrupted") {
      this.queue.unshift({ text, ask, reply });
      this.held = true;
    } else if (ask) this.told = ask;
    this.phase = "waiting";
    this.pump();
  }

  /** `tapped`: you opened it, rather than the countdown. */
  private async listen(tapped = false) {
    if (this.closed || this.away || this.parked || this.phase === "starting" || this.phase === "listening") return;
    this.wait(false);
    const request = this.open();
    // Not answerable until you've heard it.
    if (request && this.told !== request.requestId) {
      this.paused = false;
      this.held = false;
      this.queue = [{ text: prompt(request, this.step), ask: request.requestId }];
      this.phase = "waiting";
      return this.pump();
    }
    const op = ++this.op;
    // Speech of a message that was interrupted is kept for the message, not taken as an answer.
    if (request && !this.answering) {
      this.draft = this.draft.followedBy(this.take);
      this.take = this.blank();
    } else if (!request) {
      this.take = this.draft.followedBy(this.take);
      this.draft = this.blank();
    }
    this.answering = request?.requestId;
    this.paused = false;
    this.held = false;
    this.problem = undefined;
    this.quiet();
    this.set("starting");
    try {
      const take = this.take;
      const recording = await this.io.record(
        () => void this.interrupt(),
        (samples) => take.hear(samples),
      );
      if (op !== this.op) return void recording.stop().catch(() => {});
      this.recording = recording;
      this.io.chime();
      if (!request) this.timing.micOpen(tapped);
      this.set("listening");
    } catch (e) {
      if (op !== this.op) return;
      this.paused = true;
      this.problem = this.io.microphoneProblem(e);
      this.queue = [{ text: this.problem }];
      this.phase = "waiting";
      this.pump();
    }
  }

  /** Stops the recording under way and keeps what it has. */
  private async keep() {
    const recording = this.recording;
    this.recording = undefined;
    if (!recording) return true;
    // Into the message as it is now: a Discard meanwhile starts another, which mustn't get this.
    const into = this.take;
    const part = await recording.stop().catch(() => undefined);
    if (part) into.keep(part);
    return !!part;
  }

  private async finish() {
    const op = ++this.op;
    // An answer is part of the exchange under way, not a new one.
    if (!this.answering) this.timing.begin(this.seen);
    this.set("transcribing");
    const kept = await this.keep();
    if (op !== this.op) return;
    if (!this.answering) this.timing.mark("decoded");
    if (!kept) return this.again("The recording was lost. Say it again.");
    const take = this.take;
    this.take = this.blank();
    if (!this.answering) this.timing.speech(take.length);
    if (take.length < SHORTEST) return this.again("I didn't hear anything.");
    await this.recognize(take);
  }

  private async recognize(take: Take) {
    const op = ++this.op;
    this.set("transcribing");
    let said: string;
    try {
      const { text, ...server } = await take.text();
      if (op === this.op && !this.answering) this.timing.recognized(server);
      said = text.trim();
    } catch {
      if (op === this.op)
        this.fail("I couldn't turn that into text. Tap to try again.", () => void this.recognize(take));
      return;
    }
    if (op !== this.op) return;
    if (!said) return this.again("I didn't hear anything.");
    this.heard = said;
    const request = this.open();
    if (this.answering) {
      // Answered elsewhere while you spoke: what you said was for it alone.
      if (request?.requestId !== this.answering) return this.again("That was already answered.");
      return this.answer(request, said);
    }
    this.timing.posting(this.seen);
    await this.send(said);
  }

  private async answer(request: WaitingRequest, said: string) {
    const outcome = hear(request, this.step, said);
    if (outcome.kind === "unclear") return this.again(`I didn't get that.\n${prompt(request, this.step)}`);
    if (outcome.kind === "more") {
      this.step = outcome.step;
      return this.again(prompt(request, this.step));
    }
    await this.post(
      () =>
        outcome.kind === "permission"
          ? this.io.answerPermission(request.requestId, outcome.optionId)
          : this.io.answerQuestion(request.requestId, outcome.answer),
      "The answer wasn't sent. Tap to try again.",
      () => {
        this.answered.add(request.requestId);
        this.again(outcome.say);
      },
    );
  }

  private send(text: string) {
    return this.post(
      async () => {
        await this.io.send(text);
        this.timing.mark("sent");
      },
      "Your message wasn't sent. Tap to try again.",
      () => {
        this.phase = "waiting";
        this.pump();
      },
    );
  }

  private async post(request: () => Promise<unknown>, problem: string, then: () => void) {
    this.op++;
    this.set("transcribing");
    this.expect();
    this.posting = true;
    try {
      await request();
    } catch {
      this.posting = false;
      this.started();
      this.fail(problem, () => void this.post(request, problem, then));
      return;
    }
    this.posting = false;
    if (!this.closed) then();
  }

  /** Back to waiting, saying `text` first. */
  private again(text: string) {
    this.timing.unsent();
    this.answering = undefined;
    const request = this.open();
    // Only what ends with a request's prompt counts as having read it.
    const ask = request && text.endsWith(prompt(request, this.step)) ? request.requestId : undefined;
    this.queue.unshift({ text, ask });
    this.phase = "waiting";
    this.pump();
  }

  private fail(problem: string, retry: () => void) {
    this.problem = problem;
    this.retry = () => {
      this.problem = undefined;
      this.retry = undefined;
      this.timing.retried();
      this.quiet();
      retry();
    };
    this.set("failed");
    if (!this.parked) void this.io.say(problem);
  }
}
