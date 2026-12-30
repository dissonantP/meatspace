import { readFileSync } from "node:fs";
import { ADD_ACCOUNT_TERMINAL, CreateTerminalRequest, type Terminal } from "@meatspace/shared";
import { writeJsonFile } from "../json-file";
import { LinkedError } from "./links";

/**
 * What of this Meatspace's terminals the user at the other end of a link sees and reaches: those of the spaces the link
 * shows, but the one the user adds an account in, which is theirs alone. A terminal is a shell, so nothing asks before
 * what runs in it, whatever the link's loosest mode, and it isn't held to its space.
 */
export const linkSeesTerminal = (terminal: Terminal, shows: (space: string) => boolean) =>
  shows(terminal.spaceId) && terminal.name !== ADD_ACCOUNT_TERMINAL;

/** A terminal as the other end is told it: without its process here. */
export const toldTerminal = ({ pid, ...terminal }: Terminal) => terminal;

/** A link's user may not give a terminal the name of the one an account is added in. */
export const NAME_TAKEN = "that name is taken";

/** What a new terminal over a link may say: its space and name. It starts in the space's folder, never one asked for. */
export function newTerminal(body: unknown, shows: (space: string) => boolean): CreateTerminalRequest {
  const read = CreateTerminalRequest.safeParse(body);
  if (!read.success) throw new LinkedError(read.error.issues[0]?.message ?? "that call can't be read", 400);
  const { spaceId, name } = read.data;
  if (!shows(spaceId)) throw new LinkedError("that space isn't open to you", 403);
  if (name === ADD_ACCOUNT_TERMINAL) throw new LinkedError(NAME_TAKEN, 403);
  return { spaceId, ...(name !== undefined && { name }) };
}

type Opened = { id: string; link: string; space: string; pid?: number | undefined };

export type LinkTerminalsOptions = {
  /** Where those opened over a link are kept, so they're ended even after a restart. */
  file: string;
  get: (id: string) => Promise<Terminal | null>;
  kill: (id: string) => Promise<boolean>;
  /** A copy on hold shares what holds them with the original, whose terminals it must not end. */
  onHold?: boolean;
};

/** How often those that couldn't be ended (their machine away, say) are tried again. */
const AGAIN_MS = 30_000;

/** The terminals that were opened over a link: each is ended once its link no longer lets it be. */
export class LinkTerminals {
  private opened: Opened[] = [];
  private allows: (link: string, space: string) => boolean = () => true;
  /** One pass at a time. */
  private sweeping: Promise<void> = Promise.resolve();

  constructor(private readonly opts: LinkTerminalsOptions) {
    try {
      this.opened = JSON.parse(readFileSync(opts.file, "utf8"));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") console.error(`reading ${opts.file}:`, e);
    }
  }

  /** `allows`: whether a link still may have a terminal in the space. */
  start(allows: (link: string, space: string) => boolean) {
    this.allows = allows;
    setInterval(() => void this.sweep(), AGAIN_MS).unref();
  }

  async add(link: string, { id, spaceId, pid }: Terminal) {
    this.opened = [...this.opened.filter((t) => t.id !== id), { id, link, space: spaceId, pid }];
    this.save();
    // What's gone by itself is forgotten.
    for (const old of this.opened.filter((t) => t.id !== id))
      if ((await this.opts.get(old.id).catch(() => undefined)) === null) this.forget(old);
    // The link may have been changed while it started.
    await this.sweep();
  }

  /** Ends those whose link no longer lets them be. */
  sweep(): Promise<void> {
    if (this.opts.onHold) return this.sweeping;
    this.sweeping = this.sweeping.then(async () => {
      for (const opened of this.opened.filter((t) => !this.allows(t.link, t.space)))
        await this.end(opened).catch((e) => console.error(`ending a link's terminal ${opened.id}:`, e));
    });
    return this.sweeping;
  }

  private async end(opened: Opened) {
    const now = await this.opts.get(opened.id);
    // What holds them may give an id out again, to one that isn't the link's.
    if (now && now.spaceId === opened.space && now.pid === opened.pid) await this.opts.kill(opened.id);
    this.forget(opened);
  }

  private forget(opened: Opened) {
    this.opened = this.opened.filter((t) => t !== opened);
    this.save();
  }

  private save() {
    writeJsonFile(this.opts.file, this.opened);
  }
}
