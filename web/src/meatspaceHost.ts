import { DEFAULT_HOST } from "@meatspace/shared";

/** The id of the machine Meatspace runs on, as the server last said; kept, so a page knows it from its start. */
const KEY = "meatspace.host";
let meatspace = globalThis.localStorage?.getItem(KEY) ?? DEFAULT_HOST;

export function learnMeatspaceHost(id = DEFAULT_HOST) {
  meatspace = id;
  if (id === DEFAULT_HOST) globalThis.localStorage?.removeItem(KEY);
  else globalThis.localStorage?.setItem(KEY, id);
}

export const meatspaceHost = () => meatspace;

export const isMeatspaceHost = (host: string) => host === meatspace;

/** The machine a space or session is on (one that names none is on `local`); Meatspace's own for none at all. */
export const hostOf = (x?: { host?: string | undefined }) => (x ? (x.host ?? DEFAULT_HOST) : meatspace);

/** A machine as a sentence names it. */
export const machineName = (host: string) => (isMeatspaceHost(host) ? "Meatspace's machine" : host);
