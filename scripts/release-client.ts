import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { RELEASE } from "../server/src/client/release";
import { recordFile, releaseRecord } from "../server/src/client/release-record";

// Makes a new release of the client: see server/src/client/release.ts. One that isn't on main yet is only written anew.

const git = (...args: string[]) => spawnSync("git", args, { encoding: "utf8", cwd: import.meta.dirname });
const onMain = git("cat-file", "-e", `origin/main:server/src/client/releases/${RELEASE}.json`).status === 0;
const release = onMain ? RELEASE + 1 : RELEASE;
const source = new URL("../server/src/client/release.ts", import.meta.url);
writeFileSync(source, readFileSync(source, "utf8").replace(/RELEASE = \d+/, `RELEASE = ${release}`));
const file = fileURLToPath(recordFile(release));
writeFileSync(file, `${JSON.stringify({ ...releaseRecord(), release }, null, 2)}\n`);
console.log(`release ${release}: ${file}`);
