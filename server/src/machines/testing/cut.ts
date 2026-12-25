import { once } from "node:events";
import { mkdtempSync, realpathSync } from "node:fs";
import { createServer } from "node:http";
import type { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { saveClientConfig } from "../../client/config";
import { pair } from "../../client/connect";
import { run } from "../../client/run";
import { MachineAgent } from "../machine-agent";
import { Machines } from "../machines";

// Cuts the wire under heavy output while input is written, turn after turn of the event loop. A process of its own,
// for cut.test.ts: when this goes wrong the process never gets out of Node's HTTP/2, and its memory fills.

const temp = () => realpathSync(mkdtempSync(join(tmpdir(), "cut-")));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const machines = new Machines(temp());
const http = createServer((_, res) => res.end());
machines.listen(http);
const sockets = new Set<Socket>();
http.on("connection", (s) => sockets.add(s));
http.listen(0, "127.0.0.1");
await once(http, "listening");
const url = `http://127.0.0.1:${(http.address() as { port: number }).port}`;
const dir = temp();
const paired = await pair(url, machines.newCode("box").code);
saveClientConfig(dir, { server: url, ...paired, folders: [dir], terminals: false });
const flood = 'setInterval(() => process.stdout.write("x".repeat(200_000) + "\\n"), 5); process.stdin.resume();';
const command = () => ({ command: process.execPath, args: ["-e", flood] });
const rules = { session: z.unknown(), folders: () => [dir], loosestMode: () => "auto" as const };
void run(dir, { log: () => undefined, starters: () => ({ claude: { command, rules } }) });
// Its silence is how the test knows it's stuck.
setInterval(() => process.send?.("alive"), 100);
for (let i = 0; i < 3; i++) {
  while (!machines.connected("box")) await sleep(20);
  const agent = new MachineAgent(machines, "box", "claude");
  agent.stdout.resume();
  await agent.settled();
  await sleep(300);
  for (const s of sockets) s.destroy();
  sockets.clear();
  for (let k = 0; k < 20; k++) {
    agent.stdin.write('{"jsonrpc":"2.0","method":"$/cancel_request"}\n');
    await new Promise((r) => setImmediate(r));
  }
  await sleep(200);
  agent.stop();
}
process.exit(0);
