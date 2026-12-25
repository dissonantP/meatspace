import type { ExchangeTiming, WaitingRequest } from "@meatspace/shared";
import type { Seen } from "./controller";

export type Timed = Omit<ExchangeTiming, "space">;
type Stage = "decoded" | "sent" | "reading";

type Exchange = {
  from: number;
  line: Omit<Timed, "end">;
  /** How the chat stood when the message was posted; absent until it is. */
  posted?: { turn?: string; writing?: string };
  /** Its turn has been seen. */
  started?: boolean;
  requestIds: string[];
};

/**
 * Times one exchange at a time, from the tap that finishes speaking until the microphone opens again,
 * and hands each to `done`. Only bookkeeping: nothing here can stop a conversation.
 */
export class Timing {
  last?: Timed;
  private exchange?: Exchange;

  constructor(private readonly done: (line: Timed) => void) {}

  begin({ model, effort, busy }: Seen) {
    this.end("next");
    this.exchange = {
      from: performance.now(),
      line: { model, effort, busy, replies: 0, requests: [] },
      requestIds: [],
    };
  }

  /** The first time a stage is reached; the reading only counts once the message is on its way. */
  mark(stage: Stage) {
    const e = this.exchange;
    if (!e || (stage === "reading" && !e.posted)) return;
    e.line[stage] ??= this.since();
  }

  speech(samples: number) {
    if (this.exchange) this.exchange.line.speech = Math.round(samples / 1600) / 10;
  }

  recognized(server: { ms?: number; loading?: boolean; pieces?: number }) {
    const line = this.exchange?.line;
    if (!line) return;
    line.recognized = this.since();
    if (server.ms !== undefined) line.recognize = { ms: server.ms, loading: !!server.loading, pieces: server.pieces };
  }

  posting({ turn, writing, fast }: Seen) {
    if (!this.exchange) return;
    this.exchange.line.fast = fast;
    this.exchange.posted ??= { turn, writing };
  }

  observe({ busy, turn, writing }: Seen, request?: WaitingRequest) {
    const e = this.exchange;
    if (!e?.posted) return;
    // A turn that was already running takes the message without a new one starting.
    e.started ||= busy || turn !== e.posted.turn;
    if (writing !== e.posted.writing) e.line.firstText ??= this.since();
    this.requests(e, request);
    if (busy) delete e.line.turnEnd;
    else if (e.started) e.line.turnEnd ??= this.since();
  }

  reply() {
    if (this.exchange?.posted) this.exchange.line.replies++;
  }

  micOpen(tapped: boolean) {
    const line = this.exchange?.line;
    // Opened in mid-turn, it isn't the end of anything.
    if (line?.turnEnd === undefined) return;
    if (!tapped) line.mic = this.since();
    this.end(tapped ? "tap" : "mic");
  }

  /** A tap to try again what failed. */
  retried() {
    if (this.exchange) this.exchange.line.retried = true;
  }

  /** The recording was discarded, nothing was heard in it, or its failed sending was given up on. */
  unsent() {
    if (this.exchange && this.exchange.line.sent === undefined) this.end("dropped");
  }

  end(end: Timed["end"]) {
    const e = this.exchange;
    if (!e) return;
    this.exchange = undefined;
    this.last = { ...e.line, end };
    this.done(this.last);
  }

  private requests(e: Exchange, request?: WaitingRequest) {
    e.line.requests.forEach((r, i) => {
      if (e.requestIds[i] !== request?.requestId) r.answered ??= this.since();
    });
    if (!request || e.requestIds.includes(request.requestId) || e.requestIds.length >= 100) return;
    e.requestIds.push(request.requestId);
    e.line.requests.push({ kind: request.kind, asked: this.since() });
  }

  private since() {
    return Math.max(0, Math.round(performance.now() - (this.exchange?.from ?? performance.now())));
  }
}

/** The times in seconds from the tap, to look at. */
export function timesOf(line: Timed): string {
  const s = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
  const stages = (
    [
      ["Recording decoded", line.decoded],
      ["Recognized", line.recognized],
      ["Sent", line.sent],
      ["First text", line.firstText],
      ["Turn over", line.turnEnd],
      ["Reading", line.reading],
      ["Mic open", line.mic],
    ] as const
  ).flatMap(([name, ms]) => (ms === undefined ? [] : [`${name} ${s(ms)}`]));
  const server = line.recognize;
  return [
    [line.model, line.fast ? "fast" : line.effort].filter(Boolean).join(", "),
    line.speech === undefined ? "" : `Spoke ${line.speech} s`,
    server ? `Recognizing took ${s(server.ms)}${server.loading ? ", loading the model" : ""}` : "",
    ...stages,
  ]
    .filter(Boolean)
    .join(" · ");
}
