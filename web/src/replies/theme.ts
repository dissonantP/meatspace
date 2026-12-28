import { type CustomTheme, THEME_CHOICES, THEME_COLORS, THEME_KINDS, ThemeSpec } from "@meatspace/shared";

/**
 * Puts the theme that's on onto `root`: its id, and for one an agent made, its choices as `data-rt-*` and its colors
 * as `--rt-*`, which custom.css draws. The names are ours and the values come from a spec checked again here, so a
 * theme writes no CSS of its own.
 */
export function applyTheme(root: HTMLElement, id: string, made?: CustomTheme) {
  for (const name of Object.keys(THEME_CHOICES)) root.removeAttribute(`data-rt-${name}`);
  root.removeAttribute("data-rt-colors");
  for (const name of [...THEME_COLORS, ...THEME_KINDS.map((k) => `tile-${k}`)])
    root.style.removeProperty(`--rt-${name}`);

  const spec = made && ThemeSpec.safeParse(made.spec);
  // One that's gone, or doesn't read, shows as "no theme".
  if (!spec?.success) {
    root.dataset.replyTheme = id.startsWith("custom-") ? "none" : id;
    return;
  }
  root.dataset.replyTheme = "custom";
  const { colors, kinds, ...choices } = spec.data;
  for (const name of Object.keys(THEME_CHOICES) as (keyof typeof THEME_CHOICES)[]) {
    const value = choices[name];
    if (value) root.setAttribute(`data-rt-${name}`, value);
  }
  if (!colors) return;
  root.setAttribute("data-rt-colors", "");
  const set = (name: string, [light, dark]: [string, string]) =>
    root.style.setProperty(`--rt-${name}`, `light-dark(${light}, ${dark})`);
  for (const name of THEME_COLORS) set(name, colors[name]);
  for (const name of THEME_KINDS) set(`tile-${name}`, kinds?.[name] ?? colors.tile);
}
