import { LOCAL_HOST } from "@meatspace/shared";
import { looseness } from "./cli/loosest";
import { isRemote } from "./off-machine";

/** The permission mode new sessions start in, unless the caller or their role picks one. */
export const DEFAULT_MODE = "auto";

/** The mode that asks before anything that isn't read-only. */
const ASK = "default";

type Caller = { modes?: { currentModeId?: string }; host?: string | undefined; spaceId?: string | undefined };

/**
 * The mode agent session `caller` is in, as its agent says; DEFAULT_MODE for one whose agent reports no modes, not a
 * (maybe looser) default or role mode. What a session it starts may run in is modeFor's.
 */
export const callerMode = (caller?: Caller) => caller?.modes?.currentModeId ?? DEFAULT_MODE;

/** Whether an agent in mode `yours` may start one in `mode`: not a looser one. Unset, it could be any. */
export const allowsAsMuch = (yours: string, mode: string | undefined) =>
  mode !== undefined && looseness(mode) <= looseness(yours);

/**
 * The mode a session started by `caller` on `host` (Meatspace's own without one) runs in: the caller's own, so it never
 * gets more than the caller's. What an agent on another machine says it's in may be made up, so it counts only if it's
 * stricter than what its space is set to. That was set for its own machine, so on any other the session asks first.
 */
export function modeFor(
  caller: Caller | undefined,
  spaces: { has(id: string): boolean; get(id: string): { settings: { permissionMode?: string | undefined } } },
  host: string = LOCAL_HOST,
): string {
  const said = callerMode(caller);
  if (!isRemote(caller)) return said;
  const id = caller?.spaceId;
  const own = host === caller?.host && id && spaces.has(id) && spaces.get(id).settings.permissionMode;
  const set = own || ASK;
  return looseness(said) < looseness(set) ? said : set;
}
