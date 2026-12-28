import { SystemLoad, type SystemReading, Unavailable } from "@meatspace/shared";
import { z } from "zod";
import { isMeatspaceHost } from "../meatspaceHost";

const None = z.object({ unavailable: Unavailable });

/** By which of the two it is, so a reply that's wrong is told apart by the field that is. */
export const parseReading = (body: unknown): SystemReading =>
  typeof body === "object" && body !== null && "unavailable" in body ? None.parse(body) : SystemLoad.parse(body);

/** Where a machine's load is read, with its programs when the task manager asks. */
export function loadUrl(host: string, { programs = false } = {}): string {
  const query = [programs && "programs", !isMeatspaceHost(host) && `host=${encodeURIComponent(host)}`].filter(Boolean);
  return query.length ? `/api/system?${query.join("&")}` : "/api/system";
}

/** What stands where a machine's numbers would, when there are none. */
export const NO_LOAD: Record<Unavailable, string> = {
  "no-client": "No client",
  offline: "Offline",
  asleep: "Asleep",
  "old-client": "Client out of date",
  failed: "No numbers",
};
