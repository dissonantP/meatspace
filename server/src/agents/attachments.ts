import { type CommandPrefix, HostError, quote, runOnHost } from "./host-exec";
import { FolderError } from "./registry";

/** The script's exit code for an attachments folder that can't be made, or isn't a real folder. */
const REFUSED = 3;

/**
 * Saves the base64 on its stdin, after the script, as a new file in the folder `$1` (made if needed; one that isn't
 * absolute is under the home folder) named `$2$3`, or `$2-2$3` and so on if that's taken, and prints the file's full
 * path. The folder isn't followed through a symlink, and noclobber makes each name only once, so nothing is overwritten.
 */
const SCRIPT = `
case "$1" in /*) ;; *) cd -P -- "$HOME" || exit ${REFUSED};; esac
[ -L "$1" ] && exit ${REFUSED}
mkdir -p -m 700 -- "$1" && cd -P -- "$1" || exit ${REFUSED}
set -C
f="$2$3"; i=2
# In a subshell: a failed redirection on a special builtin would end the script.
until (: > "$f") 2>/dev/null; do
  [ -e "$f" ] || [ -L "$f" ] || exit 1
  f="$2-$i$3"; i=$((i + 1))
done
base64 -d >| "$f" <<'MEATSPACE_ATTACHMENT' || exit 1
`;

/**
 * A name safe to save and to put in a message as a link: no folders, control or format characters (which could disguise it), or link
 * syntax, not hidden, and short enough for a counter after it. Split into its stem and extension.
 */
export function safeName(name: string): [stem: string, ext: string] {
  const safe =
    (name.split(/[/\\]/).at(-1) ?? "")
      .replace(/[\p{Cc}\p{Cf}\u2028\u2029<>[\]]+/gu, "-")
      .replace(/^\.+/, "")
      .slice(0, 100) || "file";
  const dot = safe.lastIndexOf(".");
  return dot > 0 ? [safe.slice(0, dot), safe.slice(dot)] : [safe, ""];
}

/**
 * Saves a file attached to a message in `dir` (a space's attachments folder, central rather than in the space's
 * folder), on the host `prefix` runs commands on, and returns its full path there.
 */
export async function saveAttachment(prefix: CommandPrefix, dir: string, name: string, base64: string) {
  const [stem, ext] = safeName(name);
  const script = `set -- ${[dir, stem, ext].map(quote).join(" ")}\n${SCRIPT}${base64}\nMEATSPACE_ATTACHMENT\nprintf '%s/%s' "$PWD" "$f"\n`;
  const { code, stdout, stderr } = await runOnHost(prefix, script);
  if (code === REFUSED) throw new FolderError(`the attachments folder ${dir} can't be used`);
  if (code !== 0) throw new HostError(stderr.trim() || `saving the attachment exited with ${code}`);
  return stdout;
}
