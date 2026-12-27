import { MachineMoveCheck, type MachineMoveRequest, MachineMoveStatus } from "@meatspace/shared";
import { api, postJson } from "../api";

const url = (spaceId: string) => `/api/spaces/${encodeURIComponent(spaceId)}/machine-move`;

export async function checkMove(spaceId: string, { host, subspaces, sharing }: MachineMoveRequest) {
  const query = new URLSearchParams({ host, subspaces: String(subspaces), sharing: String(sharing) });
  return MachineMoveCheck.parse(await (await api(`${url(spaceId)}?${query}`)).json());
}

export const startMove = async (spaceId: string, request: MachineMoveRequest) =>
  MachineMoveStatus.parse(await (await postJson(url(spaceId), request)).json());

export const moveStatus = async (spaceId: string) =>
  MachineMoveStatus.parse(await (await api(`${url(spaceId)}/status`)).json());
