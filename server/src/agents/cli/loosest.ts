import type { LoosestMode } from "@meatspace/shared";
import type { AgentCli } from "./cli";
import { ASK_PROFILE } from "./codex-home";

// The loosest permission mode a machine allows. Its client enforces it (client/agent-input.ts); the server only keeps
// from offering what the client would refuse, and compares modes by it (see ../modes.ts).

/** Modes from strict to loose, under Claude Code's names and Codex's. One that isn't here is as loose as can be. */
const LOOSENESS: Record<string, number> = {
  plan: 0,
  default: 1,
  dontAsk: 1,
  [`permission-profile:${ASK_PROFILE}`]: 1,
  acceptEdits: 2,
  auto: 3,
  agent: 3,
};
export const looseness = (mode: string) => (Object.hasOwn(LOOSENESS, mode) ? (LOOSENESS[mode] as number) : 4);

/** Whether an agent arriving from elsewhere may keep `mode` under `cap`: only one whose looseness is known. */
export const keepsMode = (cap: string, mode: string) =>
  mode === cap || (Object.hasOwn(LOOSENESS, mode) && looseness(mode) <= looseness(cap));

export const allowsMode = (loosest: LoosestMode, mode: string) =>
  loosest === "bypassPermissions" || looseness(mode) <= looseness(loosest);

/** The modes a machine whose loosest is `loosest` allows. */
export const modesUpTo = (loosest: LoosestMode): string[] | "any" =>
  loosest === "bypassPermissions" ? "any" : Object.keys(LOOSENESS).filter((mode) => allowsMode(loosest, mode));

/** The answers to a permission request that switch the mode too: how Claude's plan is to be carried out. */
const SWITCHES: Record<string, string> = {
  "exit-plan-default": "default",
  "exit-plan-accept-edits": "acceptEdits",
  "exit-plan-auto": "auto",
};
/** The answers, of both adapters, that hold for what's asked, or at most for the rest of the turn. */
const ONE_TIME = new Set([
  "allow-once",
  "reject",
  "allow_once",
  "accept",
  "allow_permissions_turn",
  "allow_permissions_turn_strict_auto_review",
  "decline",
  "cancel",
  "reject_permissions",
]);

/** Whether a permission request may be answered with `optionId`: an "always" would let the agent do more than its mode does. */
export function allowsAnswer(loosest: LoosestMode, optionId: string): boolean {
  if (loosest === "bypassPermissions" || ONE_TIME.has(optionId)) return true;
  const mode = Object.hasOwn(SWITCHES, optionId) ? SWITCHES[optionId] : undefined;
  return mode !== undefined && allowsMode(loosest, mode);
}

/** `cli` on a machine that allows no mode looser than `loosest` says now. */
export const limitedTo = (cli: AgentCli, loosest: () => LoosestMode): AgentCli => ({
  ...cli,
  modes(state, role) {
    const modes = cli.modes(state, role);
    return modes && { ...modes, availableModes: modes.availableModes.filter((m) => allowsMode(loosest(), m.id)) };
  },
  startMode(modeId) {
    const mode = cli.startMode(modeId);
    return allowsMode(loosest(), mode) ? mode : cli.startMode(loosest());
  },
  permissionOptions: (options) => cli.permissionOptions(options).filter((o) => allowsAnswer(loosest(), o.optionId)),
});
