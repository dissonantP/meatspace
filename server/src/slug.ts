/** A folder name from a name or title: lowercase letters, digits and dashes, never empty or hidden. */
export function slug(text: string, fallback: string) {
  const s = text
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/, "");
  return s || fallback;
}
