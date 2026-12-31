import { HostCheck, HostInfo, HostSettings, type MachineLevel } from "@meatspace/shared";
import { api, postJson, putJson } from "../api";
import { useList } from "../useList";
import { joinWords, splitWords } from "./shellWords";

/** What a host's folders are called, wherever they show. */
export const FOLDERS = "Folders its spaces may use";

/** What a machine that can sleep has its commands for. */
export const WAKE_HINT = "Only if connecting doesn't wake the machine by itself.";
export const SLEEP_HINT = "Run after disconnecting.";

const hostUrl = (name: string) => `/api/hosts/${encodeURIComponent(name)}`;

export const parseHosts = (body: unknown) => HostInfo.array().parse(body);
export const useHosts = () => useList("/api/hosts", parseHosts);

export const getHost = async (name: string) => {
  const host = parseHosts(await (await api("/api/hosts")).json()).find((h) => h.name === name);
  if (!host) throw new Error(`no machine ${name}`);
  return host;
};

/** Changes the host, or with `add` adds it, refused if the name is taken; returns it as it is now. */
export const saveHost = async (name: string, settings: HostSettings, add = false) =>
  HostInfo.parse(await (await putJson(hostUrl(name), settings, add ? { "if-none-match": "*" } : undefined)).json());

/** Sets what the agents on the host may do. */
export const setLevel = async (name: string, level: MachineLevel) =>
  HostInfo.parse(await (await putJson(`${hostUrl(name)}/level`, { level })).json());

export const deleteHost = (name: string) => api(hostUrl(name), { method: "DELETE" });

export const checkHost = async (name: string) =>
  HostCheck.parse(await (await postJson(`${hostUrl(name)}/check`, {})).json());

/**
 * A host's settings as its dialog edits them: the command and prefix each as a command line (see
 * splitWords), the roots one folder per line, and where its Sites are, if it has the client.
 */
export type HostDraft = {
  command: string;
  prefix: string;
  roots: string;
  sitesAddress: string;
  maySleep: boolean;
  wakeCommand: string;
  sleepCommand: string;
};

/** The lines of a field with one thing on each. */
export const lines = (text: string) =>
  text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

export const toHostDraft = (h: HostInfo): HostDraft => ({
  command: h.command ? joinWords(h.command) : defaultCommand(joinWords(h.prefix ?? [])),
  prefix: joinWords(h.prefix ?? []),
  roots: h.roots.join("\n"),
  sitesAddress: h.sitesAddress ?? "",
  maySleep: h.maySleep === true,
  wakeCommand: joinWords(h.wakeCommand ?? []),
  sleepCommand: joinWords(h.sleepCommand ?? []),
});

/** The agent command a host with `prefix` gets unless it's set: the claude-agent-acp adapter run through the prefix. */
const defaultCommand = (prefix: string) => `${prefix.trim()} claude-agent-acp`.trimStart();

/** A new host's draft: no prefix yet, so the bare adapter. */
export const newHostDraft: HostDraft = {
  command: defaultCommand(""),
  prefix: "",
  roots: "",
  sitesAddress: "",
  maySleep: false,
  wakeCommand: "",
  sleepCommand: "",
};

/** The draft with its prefix changed: a command that was the old prefix's default follows it, an edited one stays. */
export const withPrefix = (d: HostDraft, prefix: string): HostDraft => ({
  ...d,
  prefix,
  command: d.command === defaultCommand(d.prefix) ? defaultCommand(prefix) : d.command,
});

/** The settings the draft says, if they're valid. */
export function fromHostDraft(d: HostDraft): HostSettings | undefined {
  const prefix = splitWords(d.prefix);
  const parsed = HostSettings.safeParse({
    command: splitWords(d.command),
    // An unclosed quote fails the check.
    prefix: prefix?.length === 0 ? undefined : (prefix ?? [""]),
    roots: lines(d.roots),
  });
  return parsed.success ? parsed.data : undefined;
}

/** An optional command line's words; an unclosed quote fails the check. */
const command = (line: string) => {
  const words = splitWords(line);
  return words?.length === 0 ? undefined : (words ?? [""]);
};

/** The settings the draft says for a host with the client, if they're valid. The rest is set on its machine. */
export function clientSettings(draft: HostDraft): HostSettings | undefined {
  const { prefix, sitesAddress, maySleep } = draft;
  const parsed = HostSettings.safeParse({
    client: true,
    prefix: splitWords(prefix),
    sitesAddress: sitesAddress.trim() || undefined,
    maySleep: maySleep || undefined,
    wakeCommand: command(draft.wakeCommand),
    sleepCommand: command(draft.sleepCommand),
  });
  return parsed.success ? parsed.data : undefined;
}

/** How a host is reached: with the Meatspace client, or by a command, plain SSH as a rule. */
export type Way = "client" | "command";

export const wayOf = (h: HostInfo): Way => (h.client ? "client" : "command");

/** The settings the draft says for a host reached that way, if they're valid. */
export const settingsOf = (way: Way, d: HostDraft) => (way === "client" ? clientSettings(d) : fromHostDraft(d));
