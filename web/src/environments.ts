import {
  type EnvironmentKind,
  EnvironmentList,
  EnvironmentLosses,
  type NewEnvironmentRequest,
  Space,
} from "@meatspace/shared";
import { api, postJson, putJson } from "./api";
import { usePolled } from "./usePolled";

/** Ephemeral environments, as the server has them: the kinds, and the environments made of them. */
const URL = "/api/environments";
const POLL_MS = 2000;
const SELDOM_MS = 30_000;

const parse = (body: unknown) => EnvironmentList.parse(body);
/** Read again every couple of seconds, so a step under way shows as it goes; with `seldom`, when none is expected. */
export const useEnvironments = (seldom = false) => usePolled(URL, parse, seldom ? SELDOM_MS : POLL_MS);
export const readEnvironments = async () => parse(await (await api(URL)).json());

const at = (name: string) => `${URL}/${encodeURIComponent(name)}`;

export const createOnEnvironment = async (req: NewEnvironmentRequest) =>
  Space.parse(await (await postJson(URL, req)).json());
/** With `add`, refused if the name is taken. */
export const saveKind = (name: string, kind: EnvironmentKind, add: boolean) =>
  putJson(`${URL}/kinds/${encodeURIComponent(name)}`, kind, add ? { "if-none-match": "*" } : undefined);
export const deleteKind = (name: string) => api(`${URL}/kinds/${encodeURIComponent(name)}`, { method: "DELETE" });
export const retryEnvironment = (name: string) => postJson(`${at(name)}/retry`, {});
export const deleteEnvironment = (name: string, forget = false) =>
  api(`${at(name)}${forget ? "?forget=true" : ""}`, { method: "DELETE" });
export const environmentLosses = async (name: string) =>
  EnvironmentLosses.parse(await (await api(`${at(name)}/losses`)).json());
