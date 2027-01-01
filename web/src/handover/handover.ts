import {
  type HandoverGrantRequest,
  HandoverOffered,
  type HandoverPick,
  HandoverPicked,
  HandoverPreflight,
  HandoverStatus,
  type HandoverTake,
} from "@meatspace/shared";
import { api, postJson } from "../api";
import { useList } from "../useList";
import { usePolled } from "../usePolled";

const POLL_MS = 3000;
/** Asking over the link whether anything is offered. */
const OFFER_MS = 20_000;
const BASE = "/api/handover";

/** The spaces by name, the first few of a long list. */
export const someNames = (spaces: readonly { name: string }[]) => {
  const names = spaces.slice(0, spaces.length > 6 ? 5 : 6).map((s) => s.name);
  const more = spaces.length - names.length;
  return more ? `${names.join(", ")} and ${more} more` : names.join(", ");
};

const parseStatus = (body: unknown) => HandoverStatus.parse(body);
export const useHandover = () => usePolled(BASE, parseStatus, POLL_MS);

/** The hand-over that holds this space still here, or took it: it can be read, no more. */
export function useHanded(space: string) {
  const { value } = useHandover();
  return value?.grants.find((g) => g.state !== "offered" && g.spaces.some((s) => s.id === space));
}

const parseOffered = (body: unknown) => HandoverOffered.parse(body);
const parseOffer = (body: unknown) => HandoverPreflight.parse(body);
/** What the link offers: all of it is read only when the offer is another one, and on `refresh`. */
export function useOffer(link: string) {
  const url = `${BASE}/links/${encodeURIComponent(link)}`;
  const grant = usePolled(`${url}/offered`, parseOffered, OFFER_MS).value?.grant;
  const { list, error, refresh } = useList(grant && `${url}?grant=${encodeURIComponent(grant)}`, parseOffer);
  // With nothing offered any more, neither is the last look's error.
  return { offer: list?.offer?.grant === grant ? list?.offer : undefined, error: grant && error, refresh };
}

export const pick = async (of: HandoverPick) => HandoverPicked.parse(await (await postJson(`${BASE}/pick`, of)).json());
export const offerSpaces = (grant: HandoverGrantRequest) => postJson(`${BASE}/grants`, grant);
export const closeTerminals = (id: string) =>
  api(`${BASE}/grants/${encodeURIComponent(id)}/close-terminals`, { method: "POST" });
export const cancelOffer = (id: string) => api(`${BASE}/grants/${encodeURIComponent(id)}`, { method: "DELETE" });
export const removeOldCopies = (id: string) => postJson(`${BASE}/grants/${encodeURIComponent(id)}/remove`, {});
export const takeOver = (take: HandoverTake) => postJson(`${BASE}/take`, take);

export const giveUpTaking = () => api(`${BASE}/taking/give-up`, { method: "POST" });
