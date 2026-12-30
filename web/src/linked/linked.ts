import { type LinkChange, LinkedSpaceChat, LinkInfo, LinkInfos, type NewLink } from "@meatspace/shared";
import { api, patchJson, postJson } from "../api";
import { usePolled } from "../usePolled";

/** How often the links and the spaces over them, and an open one's chat, are read again. */
const POLL_MS = 3000;

const of = (link: string) => `/api/linked/${encodeURIComponent(link)}`;
const spaceUrl = (link: string, space: string) => `${of(link)}/spaces/${encodeURIComponent(space)}`;

const parseList = (body: unknown) => LinkInfos.parse(body);
/** The links to other Meatspaces, with their spaces; empty when there are none. */
export const useLinked = () => usePolled("/api/linked", parseList, POLL_MS);

const parseChat = (body: unknown) => LinkedSpaceChat.parse(body);
export const useLinkedChat = (link: string, space: string) => usePolled(spaceUrl(link, space), parseChat, POLL_MS);

export const sendLinked = (link: string, space: string, text: string) =>
  postJson(`${spaceUrl(link, space)}/messages`, { text });

export const dismissLinked = (link: string, message: string) =>
  api(`${of(link)}/messages/${encodeURIComponent(message)}`, { method: "DELETE" });

export const addLink = async (link: NewLink) => LinkInfo.parse(await (await postJson("/api/linked", link)).json());
export const changeLink = (id: string, change: LinkChange) => patchJson(of(id), change);
export const approveLink = (id: string) => postJson(`${of(id)}/approve`, {});
export const removeLink = (id: string) => api(of(id), { method: "DELETE" });
