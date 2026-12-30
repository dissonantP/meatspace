import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const SOCKET = resolve(import.meta.dirname, "../../client/socket.ts");
const MAIN = resolve(import.meta.dirname, "../../client/main.ts");

/**
 * Another machine, for tests: a home folder whose `meatspace-client attach` is the real one, joined to the client that
 * runs with the folder `dir` (in the test itself). `prefix` reaches it, as `ssh box` would.
 */
export function fakeBox(
  dir = mkdtempSync(join(realpathSync(tmpdir()), "box-")),
  home = mkdtempSync(join(realpathSync(tmpdir()), "box-home-")),
) {
  const bin = join(home, ".local", "bin");
  mkdirSync(bin, { recursive: true });
  const script = `import(${JSON.stringify(SOCKET)}).then(async ({ attach }) => {
    await attach(${JSON.stringify(dir)}).catch((e) => { console.error(e.message); process.exit(1); });
    process.exit();
  });`;
  writeFileSync(join(home, "attach.mjs"), script);
  /** `first`: what connecting does before anything else. */
  const install = (first = "") => {
    writeFileSync(
      join(bin, "meatspace-client"),
      `#!/bin/sh\n${first}case "$1" in move-source|shared-instructions|shared-code) MEATSPACE_CLIENT_DIR='${dir}' exec '${process.execPath}' --import '${import.meta.resolve("tsx")}' '${MAIN}' "$@";; esac\necho $$ > '${home}/pid'\necho "Welcome to box"\nexec '${process.execPath}' '${home}/attach.mjs'\n`,
    );
    chmodSync(join(bin, "meatspace-client"), 0o755);
  };
  install();
  return {
    dir,
    home,
    prefix: ["env", `HOME=${home}`],
    /** From now on connecting wakes the process group `group`, as it wakes a machine that sleeps. */
    wakes(group: number) {
      install(`/usr/bin/env kill -CONT -- -${group}\n`);
    },
    /** The machine can't be reached any more. */
    unplug() {
      writeFileSync(join(bin, "meatspace-client"), "#!/bin/sh\necho 'no route to box' >&2\nexit 255\n");
    },
    /** Cuts the wire: what carries it is gone from one moment to the next, with no word to either side. */
    cut() {
      process.kill(Number(readFileSync(join(home, "pid"), "utf8")), "SIGKILL");
    },
  };
}
