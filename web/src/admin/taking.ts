import { Taking } from "@meatspace/shared";
import { api, postJson, putJson } from "../api";
import { usePolled } from "../usePolled";

const parse = (body: unknown) => Taking.parse(body);

/** What's taken from the linked Meatspaces, and what can be; undefined until it loads. */
export const useTaking = (everyMs: number) => usePolled("/api/taking", parse, everyMs);

export const takeItems = (link: string, ids: string[]) => postJson("/api/taking/items", { link, ids });
export const leaveItem = (id: string) => api(`/api/taking/items?id=${encodeURIComponent(id)}`, { method: "DELETE" });
export const approveTaken = (id: string, hash: string) => postJson("/api/taking/approve", { id, hash });
export const takenUrl = (id: string) => `/api/taking/item?id=${encodeURIComponent(id)}`;
export const takeAccount = (link: string | null) => putJson("/api/taking/account", { link });
