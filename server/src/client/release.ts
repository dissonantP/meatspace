/**
 * The release of the client. It goes up when machines should update: what the server may send them changed, or the agent
 * CLIs did, or something was fixed there. `npm run release-client` raises it, and keeps what this release takes from the
 * server in ./releases, so later servers are tested against it (release.test.ts).
 */
export const RELEASE = 24;
