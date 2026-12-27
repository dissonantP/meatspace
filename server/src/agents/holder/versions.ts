// Which versions of what the server and the holder say to each other (./protocol.ts) there are, in a file that imports
// nothing, as scripts/pack-holder.ts reads it too.

/** The one they speak now. ./versions.test.ts says when it has to be raised. */
export const PROTOCOL = 1;
/**
 * The oldest one the server can still speak to a holder that runs. A deploy that raises it above what the running holder
 * speaks can't keep the agents going: it waits for them, and ends the ones that are left.
 */
export const OLDEST_PROTOCOL = 1;

/** Whether this version's server can talk to a holder that speaks `protocol`. */
export const speaks = (protocol: number) => protocol >= OLDEST_PROTOCOL && protocol <= PROTOCOL;
