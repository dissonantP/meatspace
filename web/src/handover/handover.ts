import {
  type HandoverGrantRequest,
  type HandoverPick,
  HandoverPicked,
  HandoverPreflight,
  HandoverStatus,
  type HandoverTake,
} from "@meatspace/shared";
import { api, postJson } from "../api";
import { usePolled } from "../usePolled";

const POLL_MS = 3000;
/** Looking at what's offered has the other side gather all of it, so it's not asked as often. */
const OFFER_MS = 20_000;
const BASE = "/api/handover";

const parseStatus = (body: unknown) => HandoverStatus.parse(body);
export const useHandover = () => usePolled(BASE, parseStatus, POLL_MS);

/** The hand-over that holds this space still here, or took it: it can be read, no more. */
export function useHanded(space: string) {
  const { value } = useHandover();
  return value?.grants.find((g) => g.state !== "offered" && g.spaces.some((s) => s.id === space));
}

const parseOffer = (body: unknown) => HandoverPreflight.parse(body);
export const useOffer = (link: string) => usePolled(`${BASE}/links/${encodeURIComponent(link)}`, parseOffer, OFFER_MS);

export const pick = async (of: HandoverPick) => HandoverPicked.parse(await (await postJson(`${BASE}/pick`, of)).json());
export const offerSpaces = (grant: HandoverGrantRequest) => postJson(`${BASE}/grants`, grant);
export const cancelOffer = (id: string) => api(`${BASE}/grants/${encodeURIComponent(id)}`, { method: "DELETE" });
export const removeOldCopies = (id: string) => postJson(`${BASE}/grants/${encodeURIComponent(id)}/remove`, {});
export const takeOver = (take: HandoverTake) => postJson(`${BASE}/take`, take);

export const giveUpTaking = () => api(`${BASE}/taking/give-up`, { method: "POST" });
