type Message = { id?: unknown; method?: string; params?: unknown; result?: unknown; error?: unknown };
type Request = { method: string; sessionId?: string | undefined; modeId?: string | undefined };

const OPENS = new Set(["session/new", "session/load"]);
/** What the lines that matter have in them: answers, and changes of mode. */
const READ = ['"result"', '"error"', "current_mode_update"];

/**
 * An agent process's sessions, from what passes between it and the server (ACP, a JSON value a line): which are open,
 * and the permission mode each is in, as the agent itself says.
 */
export class AgentSessions {
  /** The open ones, with the mode each is in; undefined if the agent didn't say. */
  private readonly open = new Map<string, string | undefined>();
  /** Every request it hasn't answered yet, by id. */
  private readonly asked = new Map<unknown, Request>();
  /** The line it's in the middle of, as it came. */
  private partial: string[] = [];

  /** How many are open. One that's being opened counts. */
  get count() {
    return this.open.size + [...this.asked.values()].filter(({ method }) => OPENS.has(method)).length;
  }

  modeOf(session: string) {
    return this.open.get(session);
  }

  /** Whether the agent still owes an answer with this id: another request with it could pass one's answer off as the other's. */
  owes(id: unknown) {
    return this.asked.has(id);
  }

  /** A message the agent was given. */
  heard({ id, method, params }: Message) {
    if (method === undefined) return;
    const { sessionId, modeId } = (params ?? {}) as { sessionId?: string; modeId?: string };
    if (id !== undefined) this.asked.set(id, { method, sessionId, modeId });
    if (method === "session/close" && sessionId) this.open.delete(sessionId);
    // Until it says again.
    else if (OPENS.has(method) && sessionId && this.open.has(sessionId)) this.open.set(sessionId, undefined);
  }

  /** What the agent wrote. */
  said(chunk: Uint8Array) {
    const [rest = "", ...lines] = Buffer.from(chunk).toString("latin1").split("\n");
    this.partial.push(rest);
    if (!lines.length) return;
    const whole = [this.partial.join(""), ...lines.slice(0, -1)];
    this.partial = lines.slice(-1);
    for (const line of whole) {
      // Most of it is chat, which isn't worth reading here.
      if (!READ.some((word) => line.includes(word))) continue;
      try {
        this.read(JSON.parse(line));
      } catch {}
    }
  }

  private read({ id, method, params, result, error }: Message) {
    if (method === "session/update") {
      const { sessionId, update } = params as {
        sessionId: string;
        update: { sessionUpdate: string; currentModeId: string };
      };
      if (update.sessionUpdate === "current_mode_update" && this.open.has(sessionId))
        this.open.set(sessionId, update.currentModeId);
    }
    const request = this.asked.get(id);
    if (method !== undefined || !request) return;
    this.asked.delete(id);
    // Otherwise nothing was opened or changed.
    if (error !== undefined || !(OPENS.has(request.method) || request.method === "session/set_mode")) return;
    const { sessionId, modes } = (result ?? {}) as { sessionId?: string; modes?: { currentModeId?: string } };
    const session = request.sessionId ?? sessionId;
    if (session) this.open.set(session, request.modeId ?? modes?.currentModeId);
  }
}
