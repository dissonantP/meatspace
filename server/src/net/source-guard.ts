import type { Server } from "node:net";

// Behind a reverse proxy the server talks to one peer only (the proxy). With an allowed source
// set, a connection from any other address, loopback included, is destroyed before a byte is
// read. The host firewall is the first layer; this is the second, in the app.

/** `::ffff:1.2.3.4` is how Node shows an IPv4 peer on a dual-stack socket. */
function normalize(address: string): string {
  return address.replace(/^::ffff:/iu, "");
}

export function isAllowedSource(remote: string | undefined, allowed: string): boolean {
  return remote !== undefined && normalize(remote) === normalize(allowed);
}

/** Drop every connection to `server` whose source address is not `allowed`. */
export function guardSource(server: Server, allowed: string): void {
  server.on("connection", (socket) => {
    if (!isAllowedSource(socket.remoteAddress, allowed)) socket.destroy();
  });
}
