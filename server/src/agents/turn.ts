/** What a turn of one of our prompts was started for. */
export type PromptedFor = {
  /** The user sent it, not another agent or Meatspace. */
  fromUser: boolean;
  /** It gives the space new updates. */
  update: boolean;
  /** It runs at low effort. */
  fast: boolean;
};

/** A turn of one of our prompts. `stopped`: Stop was pressed since it began. */
export type PromptedTurn = PromptedFor & { kind: "prompted"; stopped: boolean };

/**
 * A turn Claude Code started by itself, seen from its task `taskId`. `worked`: it has shown work, an update that isn't
 * about the task itself. `hooked`: its hook told of it too.
 */
export type OwnTurn = { kind: "own"; taskId: string; worked: boolean; hooked: boolean };

/** A turn Claude Code started by itself that only its UserPromptSubmit hook told of: the session still counts as idle. */
export type HookTurn = { kind: "hook" };

export type Turn = PromptedTurn | OwnTurn | HookTurn;

/** The turn a session is in, if any. Each has its own object, so what comes after an await can tell if it's still on. */
export class TurnTracker {
  private turn: Turn | undefined;

  /** `onHooked` is called when `hooked` changes. */
  constructor(private readonly onHooked: (hooked: boolean) => void = () => {}) {}

  get current(): Turn | undefined {
    return this.turn;
  }

  /** The turn Claude Code started by itself, if it's in one we've seen. */
  get own(): OwnTurn | undefined {
    return this.turn?.kind === "own" ? this.turn : undefined;
  }

  /** Whether a hook told of the turn. */
  get hooked(): boolean {
    return this.turn?.kind === "hook" || !!this.own?.hooked;
  }

  startPrompted(what: PromptedFor): PromptedTurn {
    const turn: PromptedTurn = { kind: "prompted", ...what, stopped: false };
    this.set(turn);
    return turn;
  }

  startOwn(taskId: string): OwnTurn {
    const turn: OwnTurn = { kind: "own", taskId, worked: false, hooked: this.hooked };
    this.set(turn);
    return turn;
  }

  /** The hook of a turn's start ran, for a turn that isn't one of our prompts'. */
  hookRan() {
    const { own } = this;
    if (own) own.hooked = true;
    this.set(this.turn ?? { kind: "hook" });
  }

  end() {
    this.set(undefined);
  }

  private set(turn: Turn | undefined) {
    this.turn = turn;
    this.onHooked(this.hooked);
  }
}
