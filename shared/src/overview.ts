import { z } from "zod";
import { SharedItem, SharedTypeId } from "./shared-instructions";

/**
 * What needs the user, made in one place on the server (/api/overview) and read by everything that says something is
 * wrong: Admin › Overview, the top bar's icon, the pop-up and the rows about machines.
 */

/** A button on a need: what it does is all here, how it looks is the App's. */
export const NeedAction = z.discriminatedUnion("do", [
  /** `account`: it also puts Claude there on Meatspace's account, which is asked about first. */
  z.object({ do: z.literal("update"), again: z.boolean(), account: z.boolean() }),
  /** Turns sharing on there, for text or for hooks and workflows, by the client's own command. */
  z.object({ do: z.literal("turn-on"), what: z.enum(["text", "code"]) }),
  /**
   * Replaces the machine's own versions with the shared ones: `take` those the server may ask for, and `all` (every file
   * it kept) where some can only be replaced by a command there.
   */
  z.object({
    do: z.literal("use-shared"),
    take: z.array(z.string()),
    all: z.array(z.string()),
    /** Its client can send them, to be shown against the shared ones. */
    shows: z.boolean().optional(),
  }),
  /** Keeps its own, or leaves sharing off: not brought up again. */
  z.object({ do: z.literal("dismiss"), label: z.string() }),
  z.object({ do: z.literal("review"), item: SharedItem, machines: z.array(z.string()) }),
  /** What a linked Meatspace (`link`) has, to approve here. `replaces`: something of the user's own makes way for it. */
  z.object({
    do: z.literal("review-taken"),
    id: z.string(),
    type: SharedTypeId,
    name: z.string(),
    waiting: z.enum(["new", "changed", "removed"]),
    replaces: z.boolean().optional(),
    link: z.string(),
  }),
  z.object({ do: z.literal("login"), cli: z.string() }),
  z.object({ do: z.literal("retry"), environment: z.string() }),
  /** Updates Meatspace itself, after saying what that interrupts. */
  z.object({ do: z.literal("update-host"), again: z.boolean(), byHand: z.boolean() }),
  /** `item`: what on that page it's about, which opens there. */
  z.object({
    do: z.literal("open"),
    section: z.string(),
    label: z.string(),
    item: z.string().optional(),
    part: z.string().optional(),
  }),
]);
export type NeedAction = z.infer<typeof NeedAction>;

/** The order they're listed in: something doesn't work, something waits for the user's OK, something isn't set up. */
export const NEED_KINDS = ["broken", "review", "setup"] as const;

export const Need = z.object({
  kind: z.enum(NEED_KINDS),
  /** What a link to it names (`/admin/overview/<id>`), readable and the same for as long as the matter is. */
  id: z.string(),
  /** Another one is news again. */
  version: z.string(),
  /** Names the thing itself, for someone who never opens Admin. */
  title: z.string(),
  /** What doesn't work because of it, and what the button does. */
  detail: z.string(),
  /** What a command or a file said, as it is: shown only when asked for. */
  raw: z.string().optional(),
  /** A few words, for a row that already says which machine. */
  short: z.string(),
  machine: z.string().optional(),
  actions: z.array(NeedAction),
  /** The user chose to leave it as it is: nothing brings it up; a link to it still shows it. */
  dismissed: z.boolean().optional(),
});
export type Need = z.infer<typeof Need>;

/** Something that was looked at and, if `ok`, works. */
export const Working = z.object({ label: z.string(), detail: z.string(), ok: z.boolean() });
export type Working = z.infer<typeof Working>;

export const Overview = z.object({ needs: z.array(Need), working: z.array(Working) });
export type Overview = z.infer<typeof Overview>;

/** How a machine's own command went, run from here: `error` is what it said, or why it hasn't taken hold. */
export const MachineCommandResult = z.object({ error: z.string().optional(), command: z.string() });
export type MachineCommandResult = z.infer<typeof MachineCommandResult>;

export const TurnOnRequest = z.strictObject({ what: z.enum(["text", "code"]) });
export const KeepOwnRequest = z.strictObject({ id: z.string(), machine: z.string(), keep: z.boolean() });
export const DismissRequest = z.strictObject({ id: z.string() });
