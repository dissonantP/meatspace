import type { PushAlert } from "@meatspace/shared";

export class PushoverError extends Error {}

const API = "https://api.pushover.net/1/messages.json";

/** Sends an alert through Pushover; rejects with a PushoverError saying why Pushover refused it. */
export async function pushoverSend(
  keys: { userKey: string; appToken: string },
  alert: PushAlert,
  fetcher: typeof fetch = fetch,
): Promise<void> {
  const body = new URLSearchParams({
    token: keys.appToken,
    user: keys.userKey,
    title: alert.title,
    message: alert.body,
    ...(/^https?:\/\//.test(alert.url)
      ? { url: alert.url, url_title: alert.external ? "Open the site" : "Open in Meatspace" }
      : {}),
  });
  const res = await fetcher(API, { method: "POST", body, signal: AbortSignal.timeout(15_000) }).catch((e: Error) => {
    throw new PushoverError(`can't reach Pushover: ${e.message}`);
  });
  if (res.ok) return;
  const reply = (await res.json().catch(() => ({}))) as { errors?: string[] };
  throw new PushoverError(reply.errors?.join("; ") || `Pushover refused it (${res.status})`);
}
