import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// Packs what a machine gets when the Meatspace client is installed there into one script, server/dist/meatspace-client.sh:
// the built client, the pinned agent CLIs it needs, and which build it is. Part of `npm run build`.

const root = resolve(import.meta.dirname, "..");
const out = join(root, "server/dist/meatspace-client.sh");
const parts = {
  "client/main.js": join(root, "server/dist/client/main.js"),
  // What runs the agents, apart from the client.
  "agents/main.js": join(root, "server/dist/agents/holder/main.js"),
  "package.json": join(root, "deploy/client/package.json"),
  "package-lock.json": join(root, "deploy/client/package-lock.json"),
};
const script = join(root, "deploy/client/install.sh");

const build = createHash("sha256");
for (const file of [...Object.values(parts), script]) build.update(readFileSync(file));
const id = build.digest("hex").slice(0, 12);
// Of what runs the agents alone: its program, the agent CLIs and Node. While that's the same, an update of the client
// leaves them running and has nothing to take over.
const node = /^NODE=(\S+)$/m.exec(readFileSync(script, "utf8"))?.[1];
if (!node) throw new Error("the installer doesn't say which Node it brings");
const agents = createHash("sha256").update(node);
for (const file of ["agents/main.js", "package-lock.json"] as const) agents.update(readFileSync(parts[file]));

const work = mkdtempSync(join(tmpdir(), "meatspace-pack-"));
try {
  const folder = join(work, "files");
  for (const name of ["client", "agents"]) mkdirSync(join(folder, name), { recursive: true });
  for (const [name, file] of Object.entries(parts)) cpSync(file, join(folder, name));
  writeFileSync(join(folder, "build"), `${id}\n`);
  writeFileSync(join(folder, "agents/version"), `${agents.digest("hex").slice(0, 12)}\n`);
  // Without the name of the account that built it.
  const nobody = spawnSync("tar", ["--version"], { encoding: "utf8" }).stdout.includes("GNU")
    ? ["--owner=0", "--group=0", "--numeric-owner"]
    : ["--uid", "0", "--gid", "0", "--uname", "", "--gname", ""];
  const archive = join(work, "client.tar.gz");
  const { status, stderr } = spawnSync("tar", [...nobody, "-czf", archive, "-C", folder, "."], { encoding: "utf8" });
  if (status !== 0) throw new Error(`tar: ${stderr}`);
  const packed = readFileSync(archive, "base64").replace(/.{76}/g, "$&\n");
  writeFileSync(out, readFileSync(script, "utf8").replace("@CLIENT@", packed), { mode: 0o755 });
} finally {
  rmSync(work, { recursive: true, force: true });
}
