import { type ChangeFlowRequest, Flow, FlowList } from "@meatspace/shared";
import { api, postJson, putJson } from "../api";
import { usePolled } from "../usePolled";

export const flowUrl = (id: string) => `/api/flows/${encodeURIComponent(id)}`;

const parseFlows = (body: unknown) => FlowList.parse(body);

/** How often the list is read again, so a change made in another pane, device or by an agent shows. */
const POLL_MS = 3000;

export function useFlows() {
  const { value: list, error, refresh } = usePolled("/api/flows", parseFlows, POLL_MS);
  return { list, error, refresh };
}

/** `space` is the one it's made in, if any. */
export const createFlow = async (name: string, from?: string, space?: string) =>
  Flow.parse(await (await postJson("/api/flows", { name, from, space })).json());

export const getFlow = async (id: string) => Flow.parse(await (await api(flowUrl(id))).json());

/** Saves over the version it was loaded at; a change since is a 412. */
export const saveFlow = async (id: string, version: string, definition: unknown) =>
  Flow.parse(await (await putJson(flowUrl(id), definition, { "if-match": version })).json());

export const changeFlow = (id: string, version: string, changes: ChangeFlowRequest) =>
  api(flowUrl(id), {
    method: "PATCH",
    headers: { "content-type": "application/json", "if-match": version },
    body: JSON.stringify(changes),
  });

export const deleteFlow = (id: string, version: string) =>
  api(flowUrl(id), { method: "DELETE", headers: { "if-match": version } });

/** A workflow's name from what's typed: the editor allows lowercase letters, digits, dashes and underscores. */
export const flowName = (typed: string) =>
  typed
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .slice(0, 64);
