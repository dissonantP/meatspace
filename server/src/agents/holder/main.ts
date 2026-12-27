import { dirname } from "node:path";
import { adapterCommand } from "./adapters";
import { Holder } from "./holder";
import { saysVersion } from "./places";
import { spawnAgent } from "./process";
import { serveHolder } from "./serve";

// Runs this machine's agents, on its own so that they go on while the server is replaced: `main.js <folder>`, where the
// server finds it (see ./serve.ts). Whatever ends it ends them. With `--needs-modes` it's a machine's client that attaches,
// and passes on what a server elsewhere wants (see ../../client/held-agents.ts).
const [, , folder, needsModes] = process.argv;
if (!folder) {
  console.error("usage: main.js <folder for its socket>");
  process.exit(2);
}
// See ../../main.ts: node names its main thread itself, over --title's.
const { title } = process;
if (process.execArgv.some((arg) => arg.startsWith("--title="))) process.title = title;

// Its agents get this environment: not where the secret is, nor a server's settings, which one they start would take as
// its own (see dropOwnSettings in ../../config.ts, which isn't in this process's copy).
for (const name of Object.keys(process.env))
  if (name === "RUNTIME_DIRECTORY" || /^MEATS(PACE|TICK)_(?!NODE$)/.test(name)) delete process.env[name];

const holder = new Holder(
  (cli, env) => spawnAgent(adapterCommand(cli, env)),
  undefined,
  undefined,
  needsModes === "--needs-modes",
);
process.on("exit", () => holder.end());
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => process.exit(0));
await serveHolder(holder, folder);
saysVersion(folder, dirname(import.meta.dirname));
console.log("agents: ready");
