import { join } from "node:path";
import {
  ADD_ACCOUNT_TERMINAL,
  AgentSession,
  type ChatItem,
  type InboxEntry,
  inboxEntryOf,
  type LinkApiCall,
  type LinkGuard,
  LinkNeedsYou,
  type LoosestMode,
  linkApiRoute,
  PermissionAnswer,
  RenameTerminalRequest,
  type SessionEvent,
  SetModeRequest,
  SpaceTree,
  splitBriefings,
  TaskView,
  TaskViewList,
  TERMINAL_GUARDS,
  Terminal,
  TerminalList,
  TerminalOutput,
  TrackerBoard,
  type TrackerCard,
  type WaitingRequest,
} from "@meatspace/shared";
import { allowsAnswer, allowsMode } from "../agents/cli/loosest";
import { RateLimit } from "../agents/off-machine";
import type { InboxStore } from "../chain/inbox";
import { notSettings } from "../client/work";
import type { StoredRequest } from "../requests/store";
import { followed } from "../spaces/docs";
import { LinkedError, type Links } from "./links";
import { guardSchedule, isScheduleGuard, shownSchedules, told } from "./operated-schedules";
import { type LinkTerminals, linkSeesTerminal, NAME_TAKEN, newTerminal, toldTerminal } from "./operated-terminals";
import {
  type BoardOf,
  guardTracker,
  isTrackerGuard,
  type LinkTracker,
  shownBoard,
  uncovered,
} from "./operated-tracker";
import { changedEvents, type Event } from "./sse";
import type { LinkRecord } from "./store";

export type OperatedOptions = {
  links: Links;
  inbox: Pick<InboxStore, "get" | "of">;
  /** Whether the link has full access just now. */
  full: (link: string) => boolean;
  /** This Meatspace's own API, asked as its user: the one at the other end of `link`. */
  api: (request: Request, link: string) => Response | Promise<Response>;
  agentOf: (space: string) => string | undefined;
  /** The tracker's tasks. */
  requests: () => readonly StoredRequest[];
  /** The space's folder if it's on this machine; one elsewhere is guarded by that machine's client. */
  folderOf: (space: string) => string | undefined;
  /** Whether the entry holds what came over a link other than `link`, which isn't passed on to it. */
  another: (link: string, entry: InboxEntry) => boolean;
  /** Whether the turn the space's agent is on was begun by such words. */
  anotherTurn: (link: string, space: string) => boolean;
  /** Keeps the terminals opened over a link, to end them with what lets it. */
  terminals?: Pick<LinkTerminals, "start" | "add" | "sweep">;
};

type Route = NonNullable<ReturnType<typeof linkApiRoute>>;

const ANOTHER = "A turn with another Meatspace";
const terminalsOff = (name: string) =>
  `That machine doesn't let this one open terminals. To allow it, go to Admin › Links there and turn on “Let ${name} open terminals here”.`;
const isTerminalGuard = (guard: LinkGuard | undefined) =>
  (TERMINAL_GUARDS as readonly (string | undefined)[]).includes(guard);
/** The most streams one link holds open at once: the oldest ends for one more. */
const STREAMS = 20;
/** The most terminals one link holds open at once, as a browser's are limited (terminals/socket.ts). */
const TERMINALS = 16;
/** What of a terminal's output may wait for the other end before the stream is ended: it opens it again. */
const BACKLOG = 8 * 1024 * 1024;

type Stream = { link: string; space: string; terminal?: string | undefined };

function read(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    throw new LinkedError("that call can't be read", 400);
  }
}

/** A permission request with only the answers the link's loosest mode lets through. */
function offered<T extends WaitingRequest | ChatItem>(cap: LoosestMode, asked: T): T {
  if (asked.kind !== "permission") return asked;
  return { ...asked, options: asked.options.filter((o) => allowsAnswer(cap, o.optionId)) };
}

/**
 * A session offering only the modes and answers the link may pick. `hidden`: the turn is another link's, so what it
 * asks isn't passed on.
 */
function offeredSession(cap: LoosestMode, all: AgentSession, hidden: () => boolean): AgentSession {
  const { waiting: asked, ...session } = all;
  const waiting = asked && !hidden() ? asked : undefined;
  const { modes } = session;
  return {
    ...session,
    ...(modes && { modes: { ...modes, availableModes: modes.availableModes.filter((m) => allowsMode(cap, m.id)) } }),
    ...(waiting && { waiting: { ...waiting, request: offered(cap, waiting.request) } }),
  };
}

/** A HEAD answer's length in a body, as a header of it isn't passed on by a machine's client. */
function lengthAside({ status, headers }: Response): Response {
  const length = headers.get("content-length");
  return Response.json(length === null ? {} : { length: Number(length) }, { status });
}

/**
 * Refuses a change to what has programs run without anyone being asked (settings, hooks and tools of git and the agent
 * CLIs), which would get round the loosest mode: the same as a machine's client refuses the server.
 */
function writable(params: Record<string, string>, body: unknown, root: string | undefined) {
  const { name, from, to } = (body ?? {}) as Record<string, unknown>;
  try {
    // Only what's in the URL is encoded.
    for (const path of [...Object.values(params).map(decodeURIComponent), name, from, to]) {
      if (typeof path !== "string") continue;
      notSettings(path);
      // Where it really is: the folder itself may be in a settings folder, and a link may lead into one.
      for (const at of root === undefined ? [] : [join(root, path), join(root, `${path}.md`)]) {
        notSettings(at);
        notSettings(followed(at));
      }
    }
  } catch (e) {
    throw new LinkedError(e instanceof URIError ? "that path can't be read" : (e as Error).message, 403);
  }
}

const passedTree = (cap: LoosestMode, tree: SpaceTree, hidden: (space: string) => boolean): SpaceTree => {
  const { waiting, waitingSince, children, ...space } = tree;
  return {
    ...space,
    ...(waiting && !hidden(space.id) && { waiting: offered(cap, waiting), waitingSince }),
    children: children.map((child) => passedTree(cap, child, hidden)),
  };
};

/**
 * The tree with only the spaces the link shows, each under its nearest shown one. The root has to be there to hold
 * them: not shown, it's only its name.
 */
function shownTree(root: SpaceTree, shows: (space: string) => boolean): SpaceTree {
  const under = (tree: SpaceTree): SpaceTree[] => {
    const children = tree.children.flatMap(under);
    return shows(tree.id) ? [{ ...tree, children }] : children;
  };
  if (shows(root.id)) return under(root)[0] as SpaceTree;
  const { id, name } = root;
  return { id, name, nameOnly: true, settings: {}, state: "idle", newUpdates: false, children: under(root) };
}

/**
 * What the user at the other end of a link does here, when they're let: calls of this one's API, only those listed
 * (shared/linked-api.ts), and within the loosest mode the link is given. Whatever they ask, this side decides.
 */
export class Operated {
  /** The streams under way, oldest first, each ended once its link no longer lets it be. */
  private readonly streams = new Map<AbortController, Stream>();
  /** What changes something here. */
  private readonly limit = new RateLimit(300);

  constructor(private readonly opts: OperatedOptions) {
    const look = (id: string) => {
      this.end((of) => of.link === id);
      void opts.terminals?.sweep();
    };
    opts.links.on("change", look);
    opts.links.on("removed", ({ id }) => look(id));
    opts.terminals?.start((link, space) => this.allowsTerminal(link, space));
  }

  /** Whether the link lets its user operate the space just now. */
  private allows(id: string, space: string): boolean {
    const link = this.opts.links.get(id);
    return !!link && this.opts.links.live(link) && this.opts.full(id) && this.opts.links.shows(link, space);
  }

  /** Whether it lets the user have terminals in the space too, which has its own switch. */
  private allowsTerminal(id: string, space: string): boolean {
    return this.allows(id, space) && !!this.opts.links.get(id)?.gives.terminals;
  }

  private end(which: (of: Stream) => boolean) {
    for (const [stream, of] of this.streams) {
      if (!which(of)) continue;
      const may = of.terminal === undefined ? this.allows(of.link, of.space) : this.allowsTerminal(of.link, of.space);
      if (!may) stream.abort();
    }
  }

  /** What a machine is trusted with has changed, which a link that came with one goes by: terminals end at once. */
  levelsChanged() {
    this.end((of) => of.terminal !== undefined);
    void this.opts.terminals?.sweep();
  }

  async call(linkId: string, { method, path, body, ifMatch }: LinkApiCall, gone?: AbortSignal): Promise<Response> {
    const link = this.opts.links.must(linkId);
    if (!this.opts.links.live(link)) throw new LinkedError("this link is off there", 403);
    if (!this.opts.full(linkId)) throw new LinkedError("the user there hasn't let you operate its spaces", 403);
    // What's matched is what's asked: the path as a URL has it, with no query of the asker's (a resumed stream would
    // start in the middle, without the prompts that say whose each turn is).
    const { pathname, searchParams } = new URL(`http://link/api/${path}`);
    const route = linkApiRoute(method, pathname.slice("/api/".length));
    if (!route) throw new LinkedError("update needed: that can't be done over a link on the Meatspace there", 403);
    // Typing is many small calls, and no more than the shell it goes to allows anyway.
    if (method !== "GET" && method !== "HEAD" && route.guard !== "typed" && !this.limit.allow(linkId))
      throw new LinkedError("too much at once: try a little later", 429);
    const space = route.params.space;
    if (space !== undefined && !this.opts.links.shows(link, decodeURIComponent(space)))
      throw new LinkedError("that space isn't open to you", 403);
    // What's checked is what's passed on, written anew, so the route can't read it another way.
    const said = body === undefined ? undefined : read(body);
    this.guard(link, route, said);
    if (isTrackerGuard(route.guard))
      guardTracker(route.guard, this.trackerOf(link), route.params, searchParams.get("space"), said);
    const passed = isScheduleGuard(route.guard)
      ? ((await guardSchedule(route.guard, this.schedulesOf(link), route.params, said)) ?? said)
      : ((await this.guardTerminal(link, route, said)) ?? said);
    const query = new URLSearchParams([...searchParams].filter(([name]) => route.query.includes(name))).toString();
    const headers = {
      ...(said !== undefined && { "content-type": "application/json" }),
      ...(ifMatch !== undefined && { "if-match": ifMatch }),
    };
    // All spaces' board is read whole, and cut down here to what the link is shown (see uncovered).
    const own = route.guard === "boards" ? "older=1" : query;
    const request = new Request(`http://link${pathname}${own && `?${own}`}`, {
      method,
      headers,
      ...(passed !== undefined && { body: JSON.stringify(passed) }),
      ...(gone && { signal: gone }),
    });
    const answer = await this.opts.api(request, linkId);
    if (!answer.ok) return answer;
    // With no body to go with it, the length would read as one cut short.
    if (method === "HEAD") return lengthAside(answer);
    // The client on a machine, which passes this on, can't build an answer with a 204: it takes the client down.
    if (answer.status === 204) return new Response(null, { status: 202 });
    if (route.answer === "events") return this.stream(linkId, route, answer, gone);
    if (route.answer === "terminal") return this.terminalStream(link, route, answer, gone);
    return this.kept(link, route, answer, searchParams.has("older"));
  }

  private shows(link: LinkRecord) {
    return (space: string) => this.opts.links.shows(link, space);
  }

  /** This Meatspace's terminal by the id a path has, if the link's user may reach it. */
  private async terminal(link: LinkRecord, id: string): Promise<Terminal> {
    const answer = await this.opts.api(new Request(`http://link/api/terminals/${id}`), link.id);
    const found = answer.ok ? Terminal.parse(await answer.json()) : undefined;
    // A 503 is what holds it being away, which the other end is to hear as that.
    if (answer.status >= 500) throw new LinkedError("that terminal can't be reached there just now", 503);
    if (!found || !linkSeesTerminal(found, this.shows(link)))
      throw new LinkedError("there's no such terminal there", 404);
    return found;
  }

  /** Throws unless the link's user may do this to a terminal; answers with the body to pass on, if it's another. */
  private async guardTerminal(link: LinkRecord, { guard, params }: Route, body: unknown): Promise<unknown> {
    if (!isTerminalGuard(guard)) return undefined;
    if (!link.gives.terminals) throw new LinkedError(terminalsOff(link.name), 403);
    const id = params.terminal ?? "";
    if (guard === "new-terminal") return newTerminal(body, this.shows(link));
    if (RenameTerminalRequest.safeParse(body).data?.name === ADD_ACCOUNT_TERMINAL)
      throw new LinkedError(NAME_TAKEN, 403);
    if (guard === "terminal") await this.terminal(link, id);
    // Typed into one the link has open, which was looked at then: not again for every key.
    if (guard === "typed") {
      const open = [...this.streams.values()].find((s) => s.link === link.id && s.terminal === id);
      if (!open) throw new LinkedError("the terminal isn't open", 409);
      if (!this.allowsTerminal(link.id, open.space)) throw new LinkedError("that space isn't open to you", 403);
    }
    return undefined;
  }

  private async terminalStream(link: LinkRecord, { params }: Route, answer: Response, gone?: AbortSignal) {
    const id = params.terminal ?? "";
    try {
      // Looked up again: the link may have changed, or the terminal gone, while it was opened.
      const { spaceId } = await this.terminal(link, id);
      if (!answer.body || !this.allowsTerminal(link.id, spaceId))
        throw new LinkedError("that terminal isn't open to you", 403);
      if ([...this.streams.values()].filter((s) => s.link === link.id && s.terminal !== undefined).length >= TERMINALS)
        throw new LinkedError("too many terminals are open over the link", 429);
      const same = (event: Event) => (TerminalOutput.safeParse(JSON.parse(event.data)).success ? event : undefined);
      return this.held(answer.body, { link: link.id, space: spaceId, terminal: id }, same, gone, BACKLOG);
    } catch (e) {
      // Not handed on: its attach is let go.
      void answer.body?.cancel();
      throw e;
    }
  }

  /** A stream that ends with what lets the link have it. */
  private held(
    body: ReadableStream<Uint8Array>,
    of: Stream,
    change: (event: Event) => Event | undefined,
    gone?: AbortSignal,
    backlog?: number,
  ): Response {
    const stop = new AbortController();
    this.streams.set(stop, of);
    if (gone?.aborted) stop.abort();
    else gone?.addEventListener("abort", () => stop.abort(), { once: true });
    return changedEvents(body, change, stop.signal, () => this.streams.delete(stop), backlog);
  }

  /** What a link's user is judged by for a schedule: what the link shows, and the schedule as it is. */
  private schedulesOf(link: LinkRecord) {
    return {
      link: link.id,
      shows: (space: string) => this.opts.links.shows(link, space),
      there: (other: string) => !!this.opts.links.get(other),
      get: (id: string) => this.opts.api(new Request(`http://link/api/tasks/${encodeURIComponent(id)}`), link.id),
    };
  }

  /** What a link's user is judged by for the tracker. */
  private trackerOf(link: LinkRecord): LinkTracker {
    return {
      shows: (space) => this.opts.links.shows(link, space),
      requests: this.opts.requests(),
      anothers: (other) => other !== undefined && other !== link.id && !!this.opts.links.get(other),
    };
  }

  /** `older`: with every finished task, asked of all spaces' board, where parts of hidden ones are listed by themselves. */
  private async keptBoard(link: LinkRecord, board: TrackerBoard, older?: boolean): Promise<TrackerBoard> {
    const of = this.trackerOf(link);
    const all = [board.blocked, board.running, board.queued, board.sleeping, board.done].flat();
    const scheduled = all.some((c: TrackerCard) => c.schedule !== undefined);
    const tasks = scheduled
      ? TaskViewList.parse(await (await this.opts.api(new Request("http://link/api/tasks"), link.id)).json())
      : [];
    // Telling reads the space's log: once for each space, however many cards are of it.
    const turns = new Map<string, boolean>();
    const anotherTurn = (space: string) => {
      const known = turns.get(space) ?? this.opts.anotherTurn(link.id, space);
      turns.set(space, known);
      return known;
    };
    const by: BoardOf = {
      ...of,
      anotherTurn,
      anotherMessage: (id) => {
        const entry = this.opts.inbox.get(id);
        return !!entry && this.opts.another(link.id, entry);
      },
      anotherSchedule: (id) => of.anothers(tasks.find((t) => t.id === id)?.link),
    };
    return shownBoard(older === undefined ? board : uncovered(board, by, older), by);
  }

  private guard(link: LinkRecord, { guard, params }: Route, body: unknown) {
    const cap = link.gives.loosestMode;
    const loose = () => new LinkedError(`the link there doesn't allow a permission mode looser than ${cap}`, 403);
    if (guard === "mode") {
      const asked = SetModeRequest.safeParse(body);
      if (!asked.success || !allowsMode(cap, asked.data.modeId)) throw loose();
    }
    if (guard === "permission") {
      const asked = PermissionAnswer.safeParse(body);
      if (!asked.success || !allowsAnswer(cap, asked.data.optionId)) throw loose();
    }
    if (guard === "needs-you" && !LinkNeedsYou.safeParse(body).success)
      throw new LinkedError("only the \u201cneeds you\u201d mark can be changed over a link", 403);
    if (guard === "write") writable(params, body, this.opts.folderOf(params.space ?? params.id ?? ""));
    if (guard === "entry" || guard === "own") this.guardEntry(link.id, guard, decodeURIComponent(params.entry ?? ""));
  }

  private guardEntry(link: string, guard: LinkGuard, id: string) {
    // Another's words changed here would be delivered as theirs.
    if (guard === "own" && !id.startsWith(`linked.${link}.`))
      throw new LinkedError("only a message sent from there can be edited from there", 403);
    const entry = this.opts.inbox.get(id);
    if (entry && this.opts.another(link, entry)) throw new LinkedError("that message isn't yours there", 403);
  }

  /** An answer without what a turn with another link would show. */
  private async kept(
    link: LinkRecord,
    { guard, params, answer: answerOf }: Route,
    answer: Response,
    older: boolean,
  ): Promise<Response> {
    const { id, gives } = link;
    const hidden = (space: string) => this.opts.anotherTurn(id, space);
    // The space as it's changed, with all its settings, stays here.
    if (guard === "needs-you") {
      await answer.body?.cancel();
      return new Response(null, { status: 202 });
    }
    if (guard === "terminals") {
      const all = TerminalList.parse(await answer.json());
      return Response.json(all.filter((t) => linkSeesTerminal(t, this.shows(link))).map(toldTerminal));
    }
    if (answerOf === Terminal) {
      const terminal = Terminal.parse(await answer.json());
      if (guard === "new-terminal") await this.opts.terminals?.add(id, terminal);
      return Response.json(toldTerminal(terminal), { status: answer.status });
    }
    if (guard === "schedules") {
      const all = TaskViewList.parse(await answer.json());
      return Response.json(shownSchedules(all, this.schedulesOf(link)).map(told));
    }
    if (guard === "board" || guard === "boards") {
      const board = TrackerBoard.parse(await answer.json());
      return Response.json(await this.keptBoard(link, board, guard === "boards" ? older : undefined));
    }
    if (guard === "tree") {
      const tree = passedTree(gives.loosestMode, SpaceTree.parse(await answer.json()), hidden);
      return Response.json(shownTree(tree, (space) => this.opts.links.shows(link, space)));
    }
    if (answerOf === TaskView) {
      const task = TaskView.parse(await answer.json());
      return Response.json(told(task), { status: answer.status });
    }
    if (guard === "session") {
      const session = AgentSession.nullable().parse(await answer.json());
      return Response.json(session && offeredSession(gives.loosestMode, session, () => hidden(params.space ?? "")));
    }
    const space = decodeURIComponent(params.space ?? "");
    if ((guard === "work" || guard === "runs") && hidden(space))
      return Response.json(guard === "work" ? { workflows: [], subagents: [] } : []);
    return answer;
  }

  private stream(link: string, { params }: Route, answer: Response, gone?: AbortSignal): Response {
    if (!answer.body) return answer;
    const space = decodeURIComponent(params.space ?? "");
    const held = [...this.streams].filter(([, of]) => of.link === link && of.terminal === undefined);
    for (const [old] of held.slice(0, Math.max(0, held.length - STREAMS + 1))) old.abort();
    return this.held(answer.body, { link, space }, this.passedOn(link, space), gone);
  }

  /**
   * Whether the prompt `text` is another link's words. An entry an agent wrote names itself on top; a user's is its
   * text alone, maybe under a space's preamble.
   */
  private theirs(link: string, space: string, text: string): boolean {
    const another = (entry: InboxEntry | undefined) => !!entry && this.opts.another(link, entry);
    const named = inboxEntryOf(text);
    if (named !== undefined) return another(this.opts.inbox.get(named));
    const agent = this.opts.agentOf(space);
    if (agent === undefined) return false;
    return this.opts.inbox.of(agent).some((e) => another(e) && (text === e.text || text.endsWith(`\n\n${e.text}`)));
  }

  /**
   * A session's events as the other end gets them: a turn another link's words began is left out, and so is what waits
   * or was delivered of such words. Items keep their places, which later updates name.
   */
  private passedOn(link: string, space: string) {
    /** For each prompt's place, whether another link's words are there. */
    const prompts = new Map<number, boolean>();
    const kept = (entry: string) => {
      const found = this.opts.inbox.get(entry);
      return !found || !this.opts.another(link, found);
    };
    const under = (index: number) => {
      let at = -1;
      for (const prompt of prompts.keys()) if (prompt <= index && prompt > at) at = prompt;
      return prompts.get(at) ?? false;
    };
    const changed = (event: SessionEvent): SessionEvent => {
      const cap = this.opts.links.get(link)?.gives.loosestMode ?? "default";
      if (event.type === "reset") prompts.clear();
      if (event.type === "session")
        return { ...event, session: offeredSession(cap, event.session, () => this.opts.anotherTurn(link, space)) };
      if (event.type === "queue" || event.type === "delivered")
        return { ...event, entries: event.entries.filter((e) => kept(e.id)) } as SessionEvent;
      if (event.type !== "item") return event;
      const { item, index } = event;
      const prompt = item.kind === "message" && item.role === "user";
      if (prompt) {
        const text = item.content.map((b) => (b.type === "text" ? b.text : "")).join("");
        const theirs = this.theirs(link, space, splitBriefings(text).text);
        // Words sent into a running turn don't make the rest of it the sender's.
        prompts.set(index, theirs || (!!item.steering && under(index - 1)));
      }
      if (!under(index)) return { ...event, item: offered(cap, item) };
      const content = prompt ? [{ type: "text" as const, text: ANOTHER }] : [];
      return { ...event, item: { kind: "message", role: "agent", content } };
    };
    return ({ data, id }: Event): Event => ({ data: JSON.stringify(changed(JSON.parse(data))), ...(id && { id }) });
  }
}
