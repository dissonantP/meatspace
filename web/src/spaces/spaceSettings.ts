import {
  DEFAULT_AGENT_CLI,
  InnerFolder,
  type SpaceColor,
  type SpaceFolder,
  SpaceWithState,
  type UpdateSpaceRequest,
} from "@meatspace/shared";
import { api, patchJson } from "../api";
import { hostOf } from "../meatspaceHost";
import { type HearDraft, hearingOf, toHearDraft } from "./hearing";

/** The permission mode a space with none set starts in: the server's own default. */
const DEFAULT_MODE = "auto";

const spaceUrl = (id: string) => `/api/spaces/${encodeURIComponent(id)}`;

export const getSpace = async (id: string) => SpaceWithState.parse(await (await api(spaceUrl(id))).json());

export const updateSpace = async (id: string, change: UpdateSpaceRequest) =>
  SpaceWithState.parse(await (await patchJson(spaceUrl(id), change)).json());

/** A space's settings as the dialog edits them: "" for no role and for the agent CLI's own model. */
export type SettingsDraft = HearDraft & {
  name: string;
  agentCli: string;
  role: string;
  host: string;
  folder?: SpaceFolder;
  permissionMode: string;
  model: string;
  /** The description set for it: "" leaves the automatic one (`autoDescription`) to count. */
  description: string;
  autoDescription?: string;
  /** Context sent with the first prompt that starts the agent; "" for none. */
  preamble: string;
  /** Where its site is; undefined while it has none (Create site makes one). */
  siteFolder?: string;
  /** Its own color; undefined takes its parent's. */
  color?: SpaceColor;
};

export function toSettingsDraft({ name, settings: s, autoDescription }: SpaceWithState): SettingsDraft {
  return {
    name,
    agentCli: s.agentCli ?? DEFAULT_AGENT_CLI,
    role: s.role ?? "",
    host: hostOf(s),
    ...(s.folder && { folder: s.folder }),
    permissionMode: s.permissionMode ?? DEFAULT_MODE,
    model: s.model ?? "",
    description: s.description ?? "",
    preamble: s.preamble ?? "",
    ...(autoDescription && { autoDescription }),
    ...toHearDraft(s.hearAboutSubspaces),
    ...(s.siteFolder && { siteFolder: s.siteFolder }),
    ...(s.color && { color: s.color }),
  };
}

export const validDraft = (d: SettingsDraft) =>
  !!d.name.trim() &&
  !!hearingOf(d) &&
  !missingFolder(d) &&
  (d.siteFolder === undefined || InnerFolder.safeParse(d.siteFolder).success);

/** A typed folder emptied: there's no going back to Auto but by a new host. */
export const missingFolder = (d: SettingsDraft) => d.folder?.kind === "existing" && !d.folder.path;

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** What the draft changes from the space as it's saved: only what differs, so a save touches only that. */
export function changesFrom(d: SettingsDraft, saved: SettingsDraft): UpdateSpaceRequest {
  const settings: NonNullable<UpdateSpaceRequest["settings"]> = {};
  if (d.agentCli !== saved.agentCli) settings.agentCli = d.agentCli;
  if (d.role !== saved.role) settings.role = d.role || null;
  if (d.host !== saved.host) settings.host = d.host;
  if (d.folder?.kind === "existing" && !same(d.folder, saved.folder))
    settings.folder = { kind: "existing", path: d.folder.path };
  // Auto on a new host is said: the server takes no change of host that doesn't say where the folder is.
  else if (d.host !== saved.host) settings.folder = { kind: "auto" };
  if (d.permissionMode !== saved.permissionMode) settings.permissionMode = d.permissionMode;
  if (d.model !== saved.model) settings.model = d.model || null;
  if (d.description.trim() !== saved.description) settings.description = d.description.trim() || null;
  if (d.preamble.trim() !== saved.preamble) settings.preamble = d.preamble.trim() || null;
  const hearing = hearingOf(d);
  if (hearing && !same(hearing, hearingOf(saved))) settings.hearAboutSubspaces = hearing;
  if (d.siteFolder !== undefined && d.siteFolder !== saved.siteFolder) settings.siteFolder = d.siteFolder;
  if (d.color !== saved.color) settings.color = d.color ?? null;
  return {
    ...(d.name.trim() !== saved.name && { name: d.name.trim() }),
    ...(Object.keys(settings).length && { settings }),
  };
}
