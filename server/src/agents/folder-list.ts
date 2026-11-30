import type { FolderListing } from "@meatspace/shared";
import { type CommandPrefix, HostError, quote, runOnHost } from "./host-exec";
import { FolderError } from "./registry";

/** The script's exit code for a path that isn't a folder at or under a root (which of the two isn't said). */
const REFUSED = 3;

/**
 * Lists `$1`'s subfolders, if its real path is at or under one of the roots after it. Prints, each
 * ended by a NUL: the outermost root it's under (real path), its real path, then its subfolders'
 * names (hidden ones and symlinks left out). The path is resolved once, by `cd -P`, and listed from
 * there, so a symlink or `..` can't lead out of the roots.
 */
const SCRIPT = `
cd -P -- "$1" 2>/dev/null || exit ${REFUSED}
# The "." keeps a trailing newline in a name, which $(...) would strip.
here=$(pwd -P; echo .); here=\${here%??}
shift
in=
for root; do
  r=$(cd -P -- "$root" 2>/dev/null && pwd -P && echo .) || continue
  r=\${r%??}
  case "$here/" in "\${r%/}/"*) [ -n "$in" ] && [ \${#in} -le \${#r} ] || in=$r ;; esac
done
[ -n "$in" ] || exit ${REFUSED}
printf '%s\\0%s\\0' "$in" "$here"
find . -mindepth 1 -maxdepth 1 -type d ! -name '.*' -exec printf '%s\\0' {} +
`;

/**
 * The subfolders of `path` on the host `prefix` runs commands on, if `path` is at or under one of
 * `roots` there (else FolderError); without a path, the roots themselves. The paths go into the
 * script as quoted words.
 */
export async function listFolders(prefix: CommandPrefix, roots: readonly string[], path?: string) {
  if (path === undefined) return { folders: [...roots] } satisfies FolderListing;
  if (!path.startsWith("/")) throw new FolderError(`not an absolute path: ${path}`);
  const {
    code,
    stdout: out,
    stderr,
  } = await runOnHost(prefix, `set -- ${[path, ...roots].map(quote).join(" ")}\n${SCRIPT}`);
  if (code === REFUSED) throw new FolderError("no such folder in the allowed folders");
  if (code !== 0) throw new HostError(stderr.trim() || `${prefix[0] ?? "sh"} exited with ${code}`);
  // The script always prints the root and the folder first.
  const [root, real, ...names] = out.split("\0").slice(0, -1) as [string, string, ...string[]];
  const join = (name: string) => `${real.replace(/\/$/, "")}/${name.replace(/^\.\//, "")}`;
  return {
    root,
    path: real,
    folders: names.map(join).sort((a, b) => a.localeCompare(b)),
  } satisfies FolderListing;
}
