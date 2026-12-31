import type {
  AgentCliStatus,
  ClaudeAccount,
  Environment,
  HostInfo,
  LinkRequestInfo,
  MachineInfo,
  Need,
  NotificationSettings,
  SharedItem,
  UpdateInfo,
} from "@meatspace/shared";
import type { Taking } from "../linked/taking";

/** One machine with the client, as the list is made from it. */
export type MachineFacts = {
  /** What it last said, with how sharing and updates there went. */
  info: MachineInfo;
  release?: number | undefined;
  /** It can be updated from here now. */
  updatable: boolean;
  /** The user keeps its Claude account its own. */
  ownAccount: boolean;
  /** The paths it's sent. */
  sent: ReadonlySet<string>;
};

/**
 * What the list is made from: only what the server already knows, so that making it probes nothing. Left out, what there
 * is to say of it isn't said.
 */
export type Facts = {
  /** Meatspace's own machine, by name. */
  here: string;
  machines: MachineFacts[];
  items: SharedItem[];
  /** Files here that aren't shared, and why. */
  left: { path: string; why: string }[];
  /** The agent CLIs on Meatspace's machine, as last looked at. */
  clis?: AgentCliStatus[] | undefined;
  /** Those something runs on here. */
  usedClis: ReadonlySet<string>;
  /** Meatspaces asking to link with this one. */
  linkRequests?: LinkRequestInfo[] | undefined;
  /** What a linked Meatspace has that's taken here and waits for review. */
  taken?: ReturnType<Taking["waiting"]> | undefined;
  /** Where turns wait for a login. */
  waiting: { host: string; cli: string }[];
  /** The Claude account Meatspace's machine is on. */
  account?: ClaudeAccount | undefined;
  notifications?: NotificationSettings | undefined;
  background?: { host: string; problem?: string | undefined } | undefined;
  environments: Environment[];
  /** Meatspace's own version, and whether there's a newer one. */
  update?: UpdateInfo | undefined;
  brokenRoles: { id: string; error: string }[];
  /** Hosts without the client, of which only the connection is known. */
  plainHosts: Pick<HostInfo, "name" | "connected" | "asleep" | "error">[];
  now: number;
};

export type Needs = (facts: Facts) => Need[];
