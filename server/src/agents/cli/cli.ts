import type * as acp from "@agentclientprotocol/sdk";
import type { AgentCliId, SkillOverrides } from "@meatspace/shared";
import type { TurnChange } from "../async-tasks";
import type { Guard } from "../held";
import type { SessionRole } from "../runtime";

/** What a session is started or loaded with, beyond its folder. */
export type SessionSetup = {
  cwd: string;
  role?: SessionRole | undefined;
  /** It has our tools. */
  tools?: boolean | undefined;
  skillOverrides?: SkillOverrides | undefined;
  windowSize?: number | undefined;
  readable?: readonly string[] | undefined;
  /** The hook before every tool call that can hold it, on Meatspace's own machine (see ../held.ts). */
  guard?: Guard | undefined;
};

/** Marks a block of a prompt as Meatspace's context rather than what was said, so it isn't shown in the chat. */
export const CONTEXT_MARK = "[Meatspace context, not the user]\n";

/** A replayed prompt's context block, which isn't shown, as when it was sent. */
export const isContext = ({ update }: acp.SessionNotification) =>
  update.sessionUpdate === "user_message_chunk" &&
  update.content.type === "text" &&
  update.content.text.startsWith(CONTEXT_MARK);

/**
 * What's particular to one agent CLI's ACP adapter. ACP is the one interface to every agent; this is all of
 * what differs between them, so the rest of Meatspace sees one shape: the `effort` config option and Claude
 * Code's permission mode ids, which settings, roles and the rules about modes are written in.
 */
export type AgentCli = {
  id: AgentCliId;
  clientCapabilities: acp.ClientCapabilities;
  /** It has no hooks of ours: Meatspace puts what they would bring on the prompt itself. */
  needsContext: boolean;
  /** A prompt's text as this CLI takes it (its skills may go by another name). */
  promptText(text: string, sessionId: string): string;
  /** What session/new and session/load are given beyond cwd and the MCP servers. */
  sessionParams(setup: SessionSetup): Record<string, unknown>;
  /** The role's model, if this CLI has it. */
  roleModel(role: SessionRole | undefined): string | undefined;
  /** The adapter's id for the thinking level option. */
  effortId: string;
  configOptions(options: acp.SessionConfigOption[] | null | undefined): acp.SessionConfigOption[] | null | undefined;
  /** The modes a session offers, under Meatspace's ids. */
  modes(modes: acp.SessionModeState | undefined, role: SessionRole | undefined): acp.SessionModeState | undefined;
  /** The adapter's id for a mode of ours. */
  agentModeId(modeId: string): string;
  /** The mode a session set to `modeId` starts in (a CLI may have no such mode). */
  startMode(modeId: string): string;
  /** A session update as the rest of Meatspace reads it; undefined to drop it. */
  update(notification: acp.SessionNotification): acp.SessionNotification | undefined;
  /** The change an update makes to the turns the agent starts itself (`open`: the id of the one running). */
  turnChange(update: { sessionUpdate: string }, open: string | undefined): TurnChange | undefined;
  /** The answers to a permission request that are offered. */
  permissionOptions(options: acp.PermissionOption[]): acp.PermissionOption[];
  /** Refuses an agent process that mustn't be used, after initialize; `ask` sends it a request of its own. */
  check?(ask: <T>(method: string) => Promise<T>): Promise<void>;
};
