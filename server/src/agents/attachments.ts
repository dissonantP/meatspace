import { type CommandPrefix, HostError, quote, runOnHost } from "./host-exec";
import { FolderError } from "./registry";

/** The hidden folder in a space's folder that holds files attached to messages. */
export const ATTACHMENTS = ".attachments";

/** The script's exit code for a folder that isn't there, or an attachments folder that isn't a real folder. */
const REFUSED = 3;

/**
 * Saves the base64 on its stdin, after the script, as a new file in `$1/.attachments` named `$2$3`, or
 * `$2-2$3` and so on if that's taken, and prints the file's full path. The folder isn't followed
 * through a symlink, and noclobber makes each name only once, so nothing is overwritten.
 */
const SCRIPT = `
cd -P -- "$1" 2>/dev/null || exit ${REFUSED}
[ -L ${ATTACHMENTS} ] && exit ${REFUSED}
mkdir -p -m 700 ${ATTACHMENTS} && cd ${ATTACHMENTS} || exit ${REFUSED}
# Kept out of git, where the space's folder is a repo.
[ -e .gitignore ] || echo '*' > .gitignore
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
 * Saves a file attached to a message in `folder`'s hidden attachments folder, on the host `prefix`
 * runs commands on, and returns its full path there.
 */
export async function saveAttachment(prefix: CommandPrefix, folder: string, name: string, base64: string) {
  const [stem, ext] = safeName(name);
  const script = `set -- ${[folder, stem, ext].map(quote).join(" ")}\n${SCRIPT}${base64}\nMEATSPACE_ATTACHMENT\nprintf '%s/%s' "$PWD" "$f"\n`;
  const { code, stdout, stderr } = await runOnHost(prefix, script);
  if (code === REFUSED) throw new FolderError(`the space's folder ${folder} isn't there`);
  if (code !== 0) throw new HostError(stderr.trim() || `saving the attachment exited with ${code}`);
  return stdout;
}
