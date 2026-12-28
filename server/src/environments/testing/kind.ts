import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { EnvironmentKind } from "@meatspace/shared";

const here = (file: string) => join(import.meta.dirname, file);

/** A kind of environment whose machines are stand-ins under `root`, made with a program of its own there. */
export function standInKind(root: string): EnvironmentKind {
  const vendor = join(root, "vendor");
  const node = `'${process.execPath}' --import '${import.meta.resolve("tsx")}' '${here("stand-in.ts")}'`;
  writeFileSync(
    vendor,
    `#!/bin/sh
if [ "$1" = connect ]; then exec sh '${here("connect.sh")}' '${root}'/"$2"; fi
exec ${node} "$1" '${root}'/"$2"
`,
    { mode: 0o755 },
  );
  return {
    prefix: [vendor, "connect", "{name}"],
    createCommand: [vendor, "create", "{name}"],
    deleteCommand: [vendor, "delete", "{name}"],
    folders: [],
    level: "replies-only",
    claudeAccount: false,
  };
}
