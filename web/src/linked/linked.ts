import { LinkedMachines, LinkedSpaceChat } from "@meatspace/shared";
import { api, postJson, putJson } from "../api";
import { usePolled } from "../usePolled";

/** How often the spaces of linked Meatspaces, and an open one's chat, are read again. */
const POLL_MS = 3000;

const of = (machine: string) => `/api/linked/${encodeURIComponent(machine)}`;
const spaceUrl = (machine: string, space: string) => `${of(machine)}/spaces/${encodeURIComponent(space)}`;

const parseList = (body: unknown) => LinkedMachines.parse(body);
/** The Meatspaces this one is linked to, with their spaces; empty when there are none. */
export const useLinked = () => usePolled("/api/linked", parseList, POLL_MS);

const parseChat = (body: unknown) => LinkedSpaceChat.parse(body);
export const useLinkedChat = (machine: string, space: string) =>
  usePolled(spaceUrl(machine, space), parseChat, POLL_MS);

export const sendLinked = (machine: string, space: string, text: string) =>
  postJson(`${spaceUrl(machine, space)}/messages`, { text });

export const shareSpaces = (machine: string, spaces: string[]) => putJson(`${of(machine)}/shared`, { spaces });

export const dismissLinked = (machine: string, message: string) =>
  api(`${of(machine)}/messages/${encodeURIComponent(message)}`, { method: "DELETE" });
