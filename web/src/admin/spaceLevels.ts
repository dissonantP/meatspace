import { type MachineLevel, SpaceOwnLevel } from "@meatspace/shared";
import { putJson } from "../api";
import { useList } from "../useList";

const parseSpaceLevels = (body: unknown) => SpaceOwnLevel.array().parse(body);
/** The spaces with a level of their own. */
export const useSpaceLevels = () => useList("/api/space-levels", parseSpaceLevels);

/** Gives the space a level of its own, or with none its machine's. */
export const setSpaceLevel = async (spaceId: string, level: MachineLevel | undefined) => {
  await putJson(`/api/space-levels/${encodeURIComponent(spaceId)}`, { level: level ?? null });
};
