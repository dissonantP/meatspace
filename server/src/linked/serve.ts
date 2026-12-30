// The command of Meatspace's own that the key of a link is limited to (`restrict,command="…"` in authorized_keys): it
// joins stdin and stdout to this account's running Meatspace, naming the link. It takes both from its arguments, which
// the line in authorized_keys sets, and never reads what the caller asked to run.
import { connect } from "node:net";
import { sayTo } from "./hello";

const [socketPath, link] = process.argv.slice(2);
if (!socketPath || !link) {
  console.error("usage: serve <Meatspace's peer socket> <link>");
  process.exit(2);
}
const socket = connect(socketPath, () => {
  // With `request` for a link, the caller says itself what it asks (linked/requests.ts).
  if (link !== "request") sayTo(socket, link);
  process.stdin.pipe(socket);
  socket.pipe(process.stdout);
});
socket.once("error", () => {
  console.error("Meatspace isn't running there");
  process.exit(1);
});
socket.once("close", () => process.exit(0));
process.stdout.on("error", () => socket.destroy());
