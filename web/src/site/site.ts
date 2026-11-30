import { type CreateSiteRequest, InnerFolder, SpaceWithState } from "@meatspace/shared";
import { postJson } from "../api";

const base = (space: string) => `/api/spaces/${encodeURIComponent(space)}/site`;

/** The folder a new site goes in when nothing else is chosen. */
export const DEFAULT_SITE_FOLDER = "site";

/** Makes the space's site in `folder`, using what's already there. */
export const createSite = async (space: string, folder: string) =>
  SpaceWithState.parse(await (await postJson(base(space), { folder } satisfies CreateSiteRequest)).json());

/** Makes the space's existing default site folder its site, if it has one; whether it did. */
export const adoptSite = async (space: string) => (await postJson(`${base(space)}/adopt`, {})).status !== 204;

/** What's wrong with `folder` as a site folder, if anything. */
export const siteFolderError = (folder: string) =>
  InnerFolder.safeParse(folder).success ? undefined : "Not a folder in the space's folder";
