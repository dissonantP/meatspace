import { Flow, FlowList } from "@meatspace/shared";
import { api, postJson, putJson } from "../api";
import { useList } from "../useList";

export const flowUrl = (id: string) => `/api/flows/${encodeURIComponent(id)}`;

const parseFlows = (body: unknown) => FlowList.parse(body);
export const useFlows = () => useList("/api/flows", parseFlows);

export const createFlow = async (name: string, from?: string) =>
  Flow.parse(await (await postJson("/api/flows", { name, from })).json());

export const getFlow = async (id: string) => Flow.parse(await (await api(flowUrl(id))).json());

/** Saves over the version it was loaded at; a change since is a 412. */
export const saveFlow = async (id: string, version: string, definition: unknown) =>
  Flow.parse(await (await putJson(flowUrl(id), definition, { "if-match": version })).json());

export const renameFlow = (id: string, version: string, name: string) =>
  api(flowUrl(id), {
    method: "PATCH",
    headers: { "content-type": "application/json", "if-match": version },
    body: JSON.stringify({ name }),
  });

export const deleteFlow = (id: string, version: string) =>
  api(flowUrl(id), { method: "DELETE", headers: { "if-match": version } });

/** A workflow's name from what's typed: the editor allows lowercase letters, digits, dashes and underscores. */
export const flowName = (typed: string) =>
  typed
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .slice(0, 64);
