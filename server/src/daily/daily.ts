import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import {
  addDays,
  BriefingCursor,
  type ChangeTodoRequest,
  type DailyGoals as DailyGoalsPage,
  Day,
  DayEntry,
  dateOf,
  dayOfDate,
  HOME_SPACE_ID,
  type SubscriptionScope,
  Todo,
} from "@meatspace/shared";
import { z } from "zod";
import type { ActivityLog } from "../activity/log";
import { originsOf } from "../agents/off-machine";
import { type Briefings, type Found, USER } from "../chain/briefings";
import { toReader } from "../chain/summaries";
import type { Summarizer } from "../chain/summarizer";
import { writeJsonFile } from "../json-file";
import type { MachineLevels } from "../machines/levels";
import type { Scheduler } from "../schedule/scheduler";
import type { DayEndSetting } from "./day-end";
import { outcomes, userMessages } from "./messages";
import { agentsHead, youPrompt } from "./prompts";

/** The first day whose log tells the user's prompts from others. */
const FIRST_DAY = "2026-12-23";
const HOUR = 3600_000;
const JOB = "daily-goals";
/** What the user reads, over every space. */
const EVERYWHERE: SubscriptionScope = { kind: "space", spaceId: HOME_SPACE_ID };

/** A past day: the stretch of the log it covers, and its entry, whose missing parts are still to be written. */
const Past = DayEntry.extend({
  from: BriefingCursor,
  until: BriefingCursor,
  /** The other machines whose agents' words the part on agents has, unless the user wrote it. */
  hosts: z.array(z.string()).optional(),
});
/** `since`: when Meatspace first ran with this, and so began to note in the log what the user wrote. */
const Stored = z.object({ since: z.string(), todos: z.array(Todo), days: z.record(Day, Past) });

/** A message of the user's as a day keeps it, with the path of the space it was in, if that was still known. */
const Message = z.object({
  at: z.string(),
  space: z.string().optional(),
  answering: z.string().optional(),
  text: z.string(),
  /** The other machine it was sent to, whose agent it answers. */
  host: z.string().optional(),
});
export type Message = z.infer<typeof Message>;

/** What agents get in place of what agents did on a day, when they aren't given it. */
const KEPT_BACK = "(It has the words of a machine whose agents the user doesn't let tell others anything.)";

/** Something `search` found. */
export type Hit = { day: Day; from: "what you did" | "what agents did" | "todo" | "message" } & Omit<
  Message,
  "at" | "host"
> & {
    at?: string;
  };

export type DailyGoalsOptions = {
  activity: ActivityLog;
  briefings: Briefings;
  scheduler: Scheduler;
  summarize: Summarizer;
  /** The most the summarizer takes in one prompt, in characters. */
  inputChars: number;
  levels: MachineLevels;
  dataDir: string;
  /** The hour a day ends at. */
  dayEnd: Pick<DayEndSetting, "get" | "set">;
  now?: () => number;
};

export class DailyGoalsError extends Error {}
export class TodoNotFoundError extends Error {}

/**
 * The user's todos, and what they did each past day, apart from what agents did: two texts written after the day ends,
 * by two runs of the summarizer, so neither gets into the other. Kept in `<data>/daily.json`, with each day's messages
 * of the user's in `<data>/daily/<day>.json`. A part that's there, written or corrected, is never written over.
 */
export class DailyGoals {
  private readonly file: string;
  private readonly dir: string;
  private stored: z.infer<typeof Stored>;
  private readonly now: () => number;

  constructor(private readonly opts: DailyGoalsOptions) {
    this.file = join(opts.dataDir, "daily.json");
    this.dir = join(opts.dataDir, "daily");
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    this.now = opts.now ?? Date.now;
    if (!existsSync(this.file))
      writeJsonFile(this.file, { since: new Date(this.now()).toISOString(), todos: [], days: {} });
    this.stored = Stored.parse(JSON.parse(readFileSync(this.file, "utf8")));
    this.schedule();
  }

  /** The user's day now. */
  today(): Day {
    return this.dayAt(this.now());
  }

  page(): DailyGoalsPage {
    const { todos, days } = this.stored;
    return { today: this.today(), todos, days: Object.keys(days).filter((d) => days[d]?.you || days[d]?.agents) };
  }

  entry(day: Day): DayEntry {
    return DayEntry.parse(this.stored.days[day] ?? {});
  }

  /** A past day's entry as agents are told it: without the words of a machine that isn't heard. */
  told(day: Day): DayEntry {
    const { agents, ...entry } = this.entry(day);
    if (agents === undefined) return entry;
    return { ...entry, agents: this.opts.levels.allHeard(this.stored.days[day]?.hosts) ? agents : KEPT_BACK };
  }

  /** What the user wrote on a past day, as agents are told it: without what it answers, if that isn't heard. */
  async toldMessages(day: Day): Promise<Omit<Message, "host">[]> {
    return (await this.messages(day)).map(({ host, answering, ...m }) => ({
      ...m,
      ...(answering && this.opts.levels.heardFrom(host) && { answering }),
    }));
  }

  /** What the user wrote on a past day. */
  async messages(day: Day): Promise<Message[]> {
    return this.stored.days[day]
      ? z.array(Message).parse(JSON.parse(await readFile(this.messagesFile(day), "utf8")))
      : [];
  }

  /** Everything agents are told with all the words of `query` in it, newest day first. */
  async search(query: string): Promise<Hit[]> {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const { todos } = this.stored;
    const hits: Hit[] = todos.map((t) => ({ day: t.done ?? t.day, from: "todo", text: t.text }));
    for (const day of Object.keys(this.stored.days)) {
      const { you = "", agents = "" } = this.told(day);
      hits.push({ day, from: "what you did", text: you }, { day, from: "what agents did", text: agents });
      hits.push(...(await this.toldMessages(day)).map((m): Hit => ({ day, from: "message", ...m })));
    }
    return hits
      .filter((h) => {
        const text = `${h.answering ?? ""} ${h.text}`.toLowerCase();
        return words.every((w) => text.includes(w));
      })
      .sort((a, b) => b.day.localeCompare(a.day));
  }

  addTodo(text: string, day: Day): Todo {
    if (day < this.today()) throw new DailyGoalsError("that day is over");
    const todo = { id: randomUUID(), text, day };
    this.save({ todos: [...this.stored.todos, todo] });
    return todo;
  }

  /** Changes a todo's text, or checks it off (it stays on today) or back on. */
  changeTodo(id: string, { text, done }: ChangeTodoRequest) {
    this.mustHave(id);
    const change = (t: Todo): Todo => ({
      ...t,
      ...(text !== undefined && { text }),
      ...(done !== undefined && { done: done ? (t.done ?? this.today()) : undefined }),
    });
    this.save({ todos: this.stored.todos.map((t) => (t.id === id ? change(t) : t)) });
  }

  removeTodo(id: string) {
    this.mustHave(id);
    this.save({ todos: this.stored.todos.filter((t) => t.id !== id) });
  }

  /** The user's own version of a past day's entry, or a part of it. */
  correct(day: Day, entry: DayEntry) {
    const past = this.stored.days[day];
    if (!past) throw new DailyGoalsError("that day isn't written yet");
    this.keep(day, { ...entry, ...(entry.agents !== undefined && { hosts: undefined }) });
  }

  private keep(day: Day, change: Partial<z.infer<typeof Past>>) {
    const past = this.stored.days[day];
    if (past) this.save({ days: { ...this.stored.days, [day]: { ...past, ...change } } });
  }

  /** The hour the user's day ends at. */
  dayEnd(): number {
    return this.opts.dayEnd.get();
  }

  setDayEnd(hour: number) {
    this.opts.dayEnd.set(hour);
    this.schedule();
  }

  /** From when on the log is still to be written about: what closed since then must be kept. */
  readTo(): string {
    return this.startIn(this.owed()[0] ?? this.today()).at;
  }

  /** Plans the next run: when the day ends, or, with a day still to be written, an hour after the last try. */
  private schedule() {
    this.opts.scheduler.set(
      JOB,
      (last) => (this.owed().length ? last + HOUR : this.startOf(addDays(this.dayAt(last), 1)).getTime()),
      () => this.writeDays(),
    );
  }

  /** Writes what's still to be written of the past days, oldest first. A part that fails is left for the next run. */
  async writeDays() {
    for (const day of this.owed()) {
      const { from, until } = this.stored.days[day] ?? (await this.collect(day));
      await this.write(day, "you", async () => {
        const messages = await this.messages(day);
        // Agents are told this part, so what an agent that isn't heard asked stays out of it.
        const answers = messages.map((m) => (this.opts.levels.heardFrom(m.host) ? m : { ...m, answering: undefined }));
        return { text: messages.length ? await this.opts.summarize(youPrompt(answers, this.opts.inputChars)) : "" };
      });
      await this.write(day, "agents", async () => {
        const found = this.found(from, until);
        if (!found) return { text: "" };
        // A session that was moved is found under each place, and a change's news lacks the turns that took a briefing.
        const changes = [...new Map(found.changes.map((c) => [c.session.id, c])).values()].map((c) => ({
          ...c,
          news: outcomes(this.opts.activity.events(c.session.id)).filter((e) => e.pos > from.pos && e.pos <= until.pos),
        }));
        // Nor what closed: the user did that.
        const text = await this.opts.briefings.summarizeLog(agentsHead, { ...found, changes, closed: [] });
        return { text: text ?? "", hosts: originsOf(changes.map((c) => c.session)) };
      });
    }
  }

  private async write(day: Day, part: keyof DayEntry, what: () => Promise<{ text: string; hosts?: string[] }>) {
    const missing = () => this.stored.days[day]?.[part] === undefined;
    if (!missing()) return;
    try {
      const { text, hosts } = await what();
      // The user may have written it meanwhile.
      if (missing()) this.keep(day, { [part]: toReader(text), ...(hosts && { hosts }) });
    } catch (e) {
      console.error(
        `daily goals: can't write ${part === "you" ? "what the user did" : "what agents did"} on ${day}:`,
        e,
      );
    }
  }

  /** Reads a day that's over from the log, one session at a time, and keeps what the user wrote on it. */
  private async collect(day: Day) {
    const { activity } = this.opts;
    const from = this.startIn(day);
    const afterPos = from.pos;
    const until = { pos: from.pos, at: this.startOf(addDays(day, 1)).toISOString() };
    const read: (Message & { session: string })[] = [];
    for (const session of activity.sessions()) {
      if (activity.last(session) <= afterPos) continue;
      const events = activity.events(session);
      for (const e of events) {
        if (e.ts < until.at) until.pos = Math.max(until.pos, e.pos);
        if (e.ts < from.at) from.pos = Math.max(from.pos, e.pos);
      }
      const inDay = userMessages(events, this.stored.since).filter((m) => m.at >= from.at && m.at < until.at);
      read.push(...inDay.map((m) => ({ ...m, session })));
      await setImmediate();
    }
    const places = new Map(this.found(from, until)?.changes.map((c) => [c.session.id, c.place.join(" / ")]));
    const messages = read
      .sort((a, b) => a.at.localeCompare(b.at))
      .map(({ session, at, ...m }): Message => {
        const space = places.get(session);
        const host = this.opts.briefings.originOf(session);
        return { at, ...(space && { space }), ...m, ...(host && { host }) };
      });
    writeJsonFile(this.messagesFile(day), messages);
    this.save({ days: { ...this.stored.days, [day]: { from, until } } });
    return { from, until };
  }

  /** Where `day` starts in the log: where the one before was cut, so a changed end of the day leaves nothing out. */
  private startIn(day: Day): BriefingCursor {
    const { [day]: past, [addDays(day, -1)]: before } = this.stored.days;
    return past?.from ?? before?.until ?? { pos: 0, at: this.startOf(day).toISOString() };
  }

  private found(from: BriefingCursor, until: BriefingCursor): Found | undefined {
    return this.opts.briefings.changes(USER, EVERYWHERE, from, until, true);
  }

  /** The past days with something still to be written, oldest first. */
  private owed(): Day[] {
    const start = this.opts.activity.first();
    if (!start) return [];
    const today = this.today();
    const owed: Day[] = [];
    const first = this.dayAt(Date.parse(start));
    for (let day = first > FIRST_DAY ? first : FIRST_DAY; day < today; day = addDays(day, 1)) {
      const { you, agents } = this.stored.days[day] ?? {};
      if (you === undefined || agents === undefined) owed.push(day);
    }
    return owed;
  }

  /** When `day` starts: at the hour the one before ends, which for one from noon on is the evening before. */
  private startOf(day: Day): Date {
    const hour = this.dayEnd();
    const d = dateOf(day);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate(), hour < 12 ? hour : hour - 24);
  }

  private dayAt(ms: number): Day {
    const date = dayOfDate(new Date(ms));
    if (ms < this.startOf(date).getTime()) return addDays(date, -1);
    const next = addDays(date, 1);
    return ms < this.startOf(next).getTime() ? date : next;
  }

  private messagesFile(day: Day) {
    return join(this.dir, `${day}.json`);
  }

  private mustHave(id: string) {
    if (!this.stored.todos.some((t) => t.id === id)) throw new TodoNotFoundError(`no todo ${id}`);
  }

  private save(change: Partial<z.infer<typeof Stored>>) {
    this.stored = { ...this.stored, ...change };
    writeJsonFile(this.file, this.stored);
  }
}
