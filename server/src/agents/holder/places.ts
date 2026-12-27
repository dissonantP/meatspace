/** What a holder that's a process of its own has in its folder, which only its account may open. */
export const SOCKET = "agents.sock";
/** What a server needs to attach, made anew each time the holder starts. */
export const SECRET = "attach-secret";
/** Made by install.sh once a newer version of the holder is installed, which takes over at a quiet moment (../holder-update.ts). */
export const UPDATE_WAITS = "update-waits";
