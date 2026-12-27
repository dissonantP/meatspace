/** What a turn of one of our prompts was started for. */
export type PromptedFor = {
  /** The user sent it, not another agent or Meatspace. */
  fromUser: boolean;
  /** It gives the space new updates. */
  update: boolean;
  /** It runs at low effort. */
  fast: boolean;
};

/**
 * Whom the reply being written is for, and whether the agent asked anything meanwhile: a reply that's owed to the user,
 * or in which it asked something, shows even if flagged as not worth showing.
 */
export type Reply = {
  /** The user is owed it: they sent the prompt, or wrote into the turn. */
  answersUser: boolean;
  /** Another agent started the turn. */
  byAgent: boolean;
  /** It asked the user something, or said it needs them. */
  asked: boolean;
};
export type RepliesTo = Omit<Reply, "asked">;

/**
 * A turn of one of our prompts: `text`, sent as the command `command`, which one logged before 436 doesn't have.
 * `conversation`: said in conversation mode. `stopped`: Stop was pressed since it began.
 */
export type PromptedTurn = PromptedFor & Sent & { kind: "prompted"; stopped: boolean };
export type Sent = { text: string; command?: string | undefined; conversation?: boolean | undefined };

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
  /** Kept beside the turn: an agent can also write and ask in one we haven't been told of. */
  private owed: Reply = nobodys();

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

  get reply(): Readonly<Reply> {
    return this.owed;
  }

  startPrompted(what: PromptedFor & Sent, { answersUser, byAgent }: RepliesTo): PromptedTurn {
    const turn: PromptedTurn = { kind: "prompted", ...what, stopped: false };
    this.owed = { answersUser, byAgent, asked: false };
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

  /** A message went into the turn. `answersUser`: the user's. */
  steered(answersUser: boolean) {
    this.owed.answersUser ||= answersUser;
  }

  /** The agent asked the user something, or said it needs them. */
  asks() {
    this.owed.asked = true;
  }

  /** Ends the turn; gives whom its reply was for. */
  end(): Reply {
    const reply = this.owed;
    this.owed = nobodys();
    this.set(undefined);
    return reply;
  }

  private set(turn: Turn | undefined) {
    this.turn = turn;
    this.onHooked(this.hooked);
  }
}

const nobodys = (): Reply => ({ answersUser: false, byAgent: false, asked: false });
