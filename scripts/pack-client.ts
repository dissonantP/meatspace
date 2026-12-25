import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// Packs what a machine gets when the Meatspace client is installed there, into server/dist/machines, for the server to
// give out: the built client, the pinned agent CLIs it needs, and which build it is. Part of `npm run build`.

const root = resolve(import.meta.dirname, "..");
const out = join(root, "server/dist/machines");
const parts = {
  "client/main.js": join(root, "server/dist/client/main.js"),
  "package.json": join(root, "deploy/client/package.json"),
  "package-lock.json": join(root, "deploy/client/package-lock.json"),
};
const script = join(root, "deploy/client/install.sh");

const build = createHash("sha256");
for (const file of [...Object.values(parts), script]) build.update(readFileSync(file));
const id = build.digest("hex").slice(0, 12);

const folder = mkdtempSync(join(tmpdir(), "meatspace-pack-"));
try {
  mkdirSync(join(folder, "client"));
  for (const [name, file] of Object.entries(parts)) cpSync(file, join(folder, name));
  writeFileSync(join(folder, "build"), `${id}\n`);
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  // What a client that updates itself asks for: of the one packed here, whatever the server runs.
  const [, release] = /RELEASE = (\d+)/.exec(readFileSync(join(root, "server/src/client/release.ts"), "utf8")) ?? [];
  writeFileSync(join(out, "release"), `${JSON.stringify({ release: Number(release) })}\n`);
  // Without the name of the account that built it: anyone who reaches the server can get this.
  const nobody = spawnSync("tar", ["--version"], { encoding: "utf8" }).stdout.includes("GNU")
    ? ["--owner=0", "--group=0", "--numeric-owner"]
    : ["--uid", "0", "--gid", "0", "--uname", "", "--gname", ""];
  const { status, stderr } = spawnSync("tar", [...nobody, "-czf", join(out, "client.tar.gz"), "-C", folder, "."], {
    encoding: "utf8",
  });
  if (status !== 0) throw new Error(`tar: ${stderr}`);
} finally {
  rmSync(folder, { recursive: true, force: true });
}
cpSync(script, join(out, "install.sh"));
