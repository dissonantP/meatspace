/** The permission mode new sessions start in, unless the caller or their role picks one. */
export const DEFAULT_MODE = "auto";

/**
 * The mode a session started by agent session `caller` runs in: the caller's own, so it never gets more than the
 * caller's. A caller whose agent reports no modes gets DEFAULT_MODE, not a (maybe looser) default or role mode.
 */
export const callerMode = (caller?: { modes?: { currentModeId?: string } }) =>
  caller?.modes?.currentModeId ?? DEFAULT_MODE;
