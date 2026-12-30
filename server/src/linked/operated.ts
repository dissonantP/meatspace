import { join } from "node:path";
import {
  AgentSession,
  type ChatItem,
  type InboxEntry,
  inboxEntryOf,
  type LinkApiCall,
  type LinkGuard,
  type LoosestMode,
  linkApiRoute,
  PermissionAnswer,
  type SessionEvent,
  SetModeRequest,
  SpaceTree,
  splitBriefings,
  TaskView,
  TaskViewList,
  type WaitingRequest,
} from "@meatspace/shared";
import { allowsAnswer, allowsMode } from "../agents/cli/loosest";
import { RateLimit } from "../agents/off-machine";
import type { InboxStore } from "../chain/inbox";
import { notSettings } from "../client/work";
import { followed } from "../spaces/docs";
import { LinkedError, type Links } from "./links";
import { guardSchedule, isScheduleGuard, shownSchedules, told } from "./operated-schedules";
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
  /** The space's folder if it's on this machine; one elsewhere is guarded by that machine's client. */
  folderOf: (space: string) => string | undefined;
  /** Whether the entry holds what came over a link other than `link`, which isn't passed on to it. */
  another: (link: string, entry: InboxEntry) => boolean;
  /** Whether the turn the space's agent is on was begun by such words. */
  anotherTurn: (link: string, space: string) => boolean;
};

type Route = NonNullable<ReturnType<typeof linkApiRoute>>;

const ANOTHER = "A turn with another Meatspace";
/** The most streams one link holds open at once: the oldest ends for one more. */
const STREAMS = 20;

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
  private readonly streams = new Map<AbortController, { link: string; space: string }>();
  /** What changes something here. */
  private readonly limit = new RateLimit(300);

  constructor(private readonly opts: OperatedOptions) {
    const look = (id: string) => {
      const link = opts.links.get(id);
      const may = !!link && opts.links.live(link) && opts.full(id);
      for (const [stream, of] of this.streams)
        if (of.link === id && !(may && opts.links.shows(link, of.space))) stream.abort();
    };
    opts.links.on("change", look);
    opts.links.on("removed", ({ id }) => look(id));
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
    if (method !== "GET" && method !== "HEAD" && !this.limit.allow(linkId))
      throw new LinkedError("too much at once: try a little later", 429);
    const space = route.params.space;
    if (space !== undefined && !this.opts.links.shows(link, decodeURIComponent(space)))
      throw new LinkedError("that space isn't open to you", 403);
    // What's checked is what's passed on, written anew, so the route can't read it another way.
    const said = body === undefined ? undefined : read(body);
    this.guard(link, route, said);
    const passed = isScheduleGuard(route.guard)
      ? ((await guardSchedule(route.guard, this.schedulesOf(link), route.params, said)) ?? said)
      : said;
    const query = new URLSearchParams([...searchParams].filter(([name]) => route.query.includes(name))).toString();
    const headers = {
      ...(said !== undefined && { "content-type": "application/json" }),
      ...(ifMatch !== undefined && { "if-match": ifMatch }),
    };
    const request = new Request(`http://link${pathname}${query && `?${query}`}`, {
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
    return this.kept(link, route, answer);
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
  ): Promise<Response> {
    const { id, gives } = link;
    const hidden = (space: string) => this.opts.anotherTurn(id, space);
    if (guard === "schedules") {
      const all = TaskViewList.parse(await answer.json());
      return Response.json(shownSchedules(all, this.schedulesOf(link)).map(told));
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
    const held = [...this.streams].filter(([, of]) => of.link === link);
    for (const [old] of held.slice(0, Math.max(0, held.length - STREAMS + 1))) old.abort();
    const stop = new AbortController();
    this.streams.set(stop, { link, space });
    gone?.addEventListener("abort", () => stop.abort(), { once: true });
    const change = this.passedOn(link, space);
    return changedEvents(answer.body, change, stop.signal, () => this.streams.delete(stop));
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
