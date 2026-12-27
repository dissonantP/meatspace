import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { installCommand } from "./machines";

test("the machine's shell gets the installer and its folders as they were typed, over ssh and otherwise", () => {
  const dir = mkdtempSync(join(tmpdir(), "install command-"));
  const installer = join(dir, "client.sh");
  writeFileSync(installer, `printf '%s\\n' "$@"\n`);
  // As ssh does: its arguments joined into one line, for a shell there. The other runs them as they are.
  writeFileSync(join(dir, "ssh"), '#!/bin/sh\nshift\nexec sh -c "$*"\n');
  writeFileSync(join(dir, "exec-in"), '#!/bin/sh\nshift\nexec "$@"\n');
  for (const name of ["ssh", "exec-in"]) chmodSync(join(dir, name), 0o755);
  const folders = ["~/Projects", "/srv/it's here", "/a b; $(id)"];
  for (const program of ["ssh", "exec-in"]) {
    const command = installCommand([program, "box"], installer, { folders, claudeAccounts: true });
    const { stdout } = spawnSync("sh", ["-c", command], {
      encoding: "utf8",
      env: { PATH: `${dir}:/usr/bin:/bin` },
    });
    expect(stdout.trimEnd().split("\n")).toEqual([...folders.flatMap((f) => ["--folder", f]), "--claude-accounts"]);
  }
  expect(installCommand(["ssh", "box"], "/m/client.sh")).toBe("ssh box sh < /m/client.sh");
});
