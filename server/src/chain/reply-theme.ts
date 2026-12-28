import { BUILT_IN_THEMES, THEME_CHOICES } from "@meatspace/shared";
import { type RepliesSetting, ReplyRefusal } from "../replies";
import { ChainError } from "./chain";

const HOW = `A reply theme is how the user's chat replies are drawn: the ready-made parts (figure, note, list, steps, table, chart, choice) and the ground of an answer. Call with name and spec to save one (the same name, or its id, changes it). use: true switches the user to it, only if they asked for that; to switch to a theme there already is, call with just its id (yours or a built-in one) and use: true. Make it look like what they asked for, boldly, and tell them it's in the Replies menu in the bottom bar.

spec (everything optional; left out, it's "No theme": plain, in the user's color scheme):
- colors: ground, ink, dim, line, main, ok, now, bad, tile, each [for light schemes, for dark schemes] as "#rrggbb". All nine or none. Text must be readable in both: ink 4.5:1 and dim, main, ok, now, bad 3:1 on ground and tile, and ground 3:1 on main, ok and bad.
- kinds: a tile color for some parts in place of tile: figure, note, list, steps, table, chart, choice (needs colors and tile: filled).
${Object.entries(THEME_CHOICES)
  .map(([name, values]) => `- ${name}: ${values.join(" | ")}`)
  .join("\n")}

display is the face of titles and the figure; title inset sits in the tile's frame line (give it tile: outline) and banner is a full-width band; chart gauges are dials and figures are big numbers; layout columns is newspaper columns and poster a huge centred answer. For a look of its own, change the structure (display, title, list, chart, layout, progress), not just colors.

Example:
{"name": "Seed catalog", "spec": {"colors": {"ground": ["#f4efdc", "#17201a"], "ink": ["#1f2a1d", "#e8ecd9"], "dim": ["#55604d", "#a3ae96"], "line": ["#b9b394", "#3d4a39"], "main": ["#8a3b12", "#e8a268"], "ok": ["#2f6b2a", "#8fd07f"], "now": ["#7a5a00", "#e3c35a"], "bad": ["#9c1f1f", "#f08a80"], "tile": ["#ece5c8", "#1f2b22"]}, "font": "serif", "title": "rule", "tile": "outline", "border": "double", "figure": "boxed"}}`;

export function replyTheme(
  replies: RepliesSetting,
  {
    name,
    spec,
    id,
    use,
  }: { name?: string | undefined; spec?: object | undefined; id?: string | undefined; use?: boolean | undefined },
) {
  const inUse = () => replies.settings().theme;
  try {
    if (spec !== undefined) {
      if (name === undefined) throw new ChainError("name the theme");
      const saved = replies.saveTheme(name, spec, id);
      if (use) replies.change({ theme: saved.id });
      return { id: saved.id, name: saved.name, inUse: inUse() === saved.id };
    }
    if (use && id) return { theme: replies.change({ theme: id }).theme };
    if (use || id || name !== undefined)
      throw new ChainError("to save a theme send name and spec; to switch to one, its id and use: true");
    return { how: HOW, inUse: inUse(), builtIn: BUILT_IN_THEMES, themes: replies.themes() };
  } catch (e) {
    if (e instanceof ReplyRefusal) throw new ChainError(e.message);
    throw e;
  }
}
