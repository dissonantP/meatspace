/** The editor's VS Code colors and fonts, each from the App token it takes. */
const TOKENS: Record<string, string[]> = {
  "--fg": [
    "foreground",
    "editor-foreground",
    "icon-foreground",
    "input-foreground",
    "dropdown-foreground",
    "editorWidget-foreground",
    "editorHoverWidget-foreground",
    "button-secondaryForeground",
    "button-foreground",
    "badge-foreground",
    "tab-activeForeground",
  ],
  "--muted": ["descriptionForeground", "disabledForeground", "input-placeholderForeground", "tab-inactiveForeground"],
  "--bg": ["editor-background"],
  "--panel": [
    "sideBar-background",
    "sideBarSectionHeader-background",
    "editorWidget-background",
    "editorHoverWidget-background",
  ],
  "--raised": [
    "dropdown-background",
    "input-background",
    "textCodeBlock-background",
    "textBlockQuote-background",
    "list-hoverBackground",
    "toolbar-hoverBackground",
    "button-secondaryBackground",
    "button-background",
    "button-hoverBackground",
    "badge-background",
  ],
  "--border": [
    "panel-border",
    "widget-border",
    "input-border",
    "dropdown-border",
    "editorWidget-border",
    "editorHoverWidget-border",
    "button-border",
    "textBlockQuote-border",
    "button-secondaryHoverBackground",
    "scrollbarSlider-background",
  ],
  "--accent": ["focusBorder", "tab-activeBorder", "progressBar-background"],
  "--hl": ["list-activeSelectionBackground"],
  "--hl-fg": ["list-activeSelectionForeground"],
  "--link": ["textLink-foreground"],
  "--danger": ["errorForeground", "inputValidation-errorBorder", "charts-red"],
  "--ok": ["testing-iconPassed", "charts-green", "debugIcon-startForeground"],
  "--sc-amber": ["charts-yellow", "editorWarning-foreground"],
  "--sc-blue": ["charts-blue"],
  "--sc-cyan": ["charts-cyan"],
  "--sc-violet": ["charts-purple"],
  "--st-working": ["charts-orange"],
  "--font": ["font-family"],
  "--mono": ["editor-font-family"],
};

/** The look the App has now, as `element` (inside it) sees it, for the editor's frame. */
export function editorTheme(element: Element) {
  const style = getComputedStyle(element);
  const vars = Object.fromEntries(
    Object.entries(TOKENS).flatMap(([token, names]) =>
      names.map((name) => [`--vscode-${name}`, style.getPropertyValue(token).trim()]),
    ),
  );
  return { type: "MEATSPACE_THEME", vars, colorScheme: style.colorScheme };
}
