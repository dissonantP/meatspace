// What's run in a shell on an environment, piped to the command that reaches it.

/** A word as a shell reads it, whatever is in it. */
export const quote = (word: string) => `'${word.replaceAll("'", `'\\''`)}'`;

/** A folder as a shell reads it, with `~/` as the account's home. */
const folderWord = (folder: string) => (folder.startsWith("~/") ? `"$HOME"/${quote(folder.slice(2))}` : quote(folder));

/** The client's installer, told what's allowed there, with the folders made first as it wants them there. */
export function installScript(installer: string, folders: readonly string[], claudeAccount: boolean): string {
  const options = [...folders.flatMap((f) => ["--folder", f]), ...(claudeAccount ? ["--claude-accounts"] : [])];
  const made = folders.map((f) => `mkdir -p -- ${folderWord(f)} || exit 1\n`).join("");
  return `${made}set -- ${options.map(quote).join(" ")}\n${installer}`;
}

/** Marks a line that names a repo with work that's nowhere else, and that the look went through. */
export const LOSS = "meatspace-loss ";
export const LOOKED = "meatspace-looked";

/** Lists the git repos in the folders that have changes, stashes or commits no remote has. */
export function lossesScript(folders: readonly string[]): string {
  const roots = (folders.length ? folders : ["~/meatspace"]).map(folderWord).join(" ");
  return `find ${roots} -name .git -prune 2>/dev/null | while IFS= read -r git; do
  repo=\${git%/.git}
  if [ -n "$(git -C "$repo" status --porcelain 2>/dev/null)$(git -C "$repo" stash list 2>/dev/null)" ] ||
    [ -n "$(git -C "$repo" log --branches --not --remotes -n 1 --format=%h 2>/dev/null)" ] ||
    [ -n "$(git -C "$repo" log HEAD --not --remotes -n 1 --format=%h 2>/dev/null)" ]; then
    printf '${LOSS}%s\\n' "$repo"
  fi
done
echo ${LOOKED}
`;
}
