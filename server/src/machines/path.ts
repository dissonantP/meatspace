/** Where clients connect. A login proxy in front must let it through: the connection has its own check (./handshake.ts). */
export const MACHINES_PATH = "/machines/connect";
/** One WebSocket message at most; HTTP/2's own frames are far smaller. */
export const MAX_MESSAGE_BYTES = 1024 * 1024;
