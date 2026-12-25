import { MachineInfo, PairingCode } from "@meatspace/shared";
import { api, postJson } from "../api";
import { usePolled } from "../usePolled";
import { joinWords } from "./shellWords";

/** How often a machine is looked at again, while its dialog waits for it to connect. */
const POLL_MS = 2000;

const parse = (body: unknown) => MachineInfo.array().parse(body);

/** The machines that run the Meatspace client, kept up to date; undefined until they load. */
export const useMachines = () => usePolled("/api/machines", parse, POLL_MS);

const machineUrl = (name: string) => `/api/machines/${encodeURIComponent(name)}`;

/** A one-time code that pairs a client as `name`; an earlier one for it stops working. */
export const newCode = async (name: string) =>
  PairingCode.parse(await (await postJson(`${machineUrl(name)}/code`, {})).json());

export const removeMachine = (name: string) => api(machineUrl(name), { method: "DELETE" });

/**
 * The address a client would connect to, without a path, if it can be one: only https (which needn't be typed), but for
 * a machine that reaches Meatspace at its own localhost (through a tunnel), as the client itself checks.
 */
export function clientAddress(text: string): string | undefined {
  const typed = text.trim();
  const full = /^[a-z]+:/i.test(typed) && !/^[^/]+:\d/.test(typed) ? typed : `https://${typed}`;
  const url = URL.canParse(full) ? new URL(full) : undefined;
  const local = url?.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname);
  return url && (url.protocol === "https:" || local) ? url.origin : undefined;
}

/** What a client is allowed on its machine. */
export type Allowed = {
  folders: readonly string[];
  terminals: boolean;
  /** Whether they were off so far, which the client keeps unless it's told. */
  terminalsWereOff?: boolean;
};

/** What to run on the other machine to install the client there; its shell expands a leading ~/. */
export function installCommand(address: string, { folders, terminals, terminalsWereOff }: Allowed): string {
  const home = /^~(\/+|$)/;
  const word = (f: string) => (f.match(home)?.[0] ?? "") + (f.replace(home, "") && joinWords([f.replace(home, "")]));
  const flags = folders.map((f) => ` --folder ${word(f)}`);
  if (!terminals) flags.push(" --no-terminals");
  else if (terminalsWereOff) flags.push(" --terminals");
  return `curl -fsSL ${joinWords([`${address}/machines/install.sh`])} | sh -s -- ${joinWords([address])}${flags.join("")}`;
}
