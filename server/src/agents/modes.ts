import { looseness } from "./cli/loosest";
import { isRemote } from "./off-machine";

/** The permission mode new sessions start in, unless the caller or their role picks one. */
export const DEFAULT_MODE = "auto";

/** The mode that asks before anything that isn't read-only. */
const ASK = "default";

type Caller = { modes?: { currentModeId?: string }; host?: string | undefined; spaceId?: string | undefined };
type Spaces = { has(id: string): boolean; get(id: string): { settings: { permissionMode?: string | undefined } } };

/**
 * The mode agent session `caller` is in, as its agent says; DEFAULT_MODE for one whose agent reports no modes, not a
 * (maybe looser) default or role mode. What an agent on another machine says it's in may be made up, so it counts only
 * if it's stricter than what the user set its space to. A session it starts runs in this one too, so never in a looser.
 */
export function callerMode(caller: Caller | undefined, spaces?: Spaces): string {
  const said = caller?.modes?.currentModeId ?? DEFAULT_MODE;
  if (!isRemote(caller)) return said;
  const id = caller?.spaceId;
  const set = (id && spaces?.has(id) && spaces.get(id).settings.permissionMode) || ASK;
  return looseness(said) < looseness(set) ? said : set;
}

/** Whether an agent in mode `yours` may start one in `mode`: not a looser one. Unset, it could be any. */
export const allowsAsMuch = (yours: string, mode: string | undefined) =>
  mode !== undefined && looseness(mode) <= looseness(yours);
