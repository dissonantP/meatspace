import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  BUILT_IN_THEMES,
  CustomTheme,
  MAX_THEMES,
  PromptChange,
  type Replies,
  RepliesChange,
  type ReplySettings,
  ThemeName,
  ThemeSpec,
} from "@meatspace/shared";
import { Hono } from "hono";
import { usersOnly } from "./auth/middleware";
import { withBody } from "./http";
import { writeJsonFile } from "./json-file";
import { editSettings, loadSettings } from "./settings";

/** A change that can't be made, with why. */
export class ReplyRefusal extends Error {}

/** A theme's id, from its name. */
const slug = (name: string) =>
  name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 24) || "theme";

const read = (one: unknown) => CustomTheme.safeParse(one).data;
const idOf = (one: unknown) => (one as { id?: unknown } | null)?.id;

/**
 * settings.json's `replies` and the themes agents made (reply-themes.json), both read on every call so a change applies
 * at once. A theme that no longer reads is left out rather than failing the rest.
 */
export class RepliesSetting {
  private readonly themesFile: string;
  constructor(private readonly configDir: string) {
    this.themesFile = join(configDir, "reply-themes.json");
  }

  settings(): ReplySettings {
    return loadSettings(this.configDir).replies;
  }

  themes(): CustomTheme[] {
    try {
      return this.saved().flatMap((one) => read(one) ?? []);
    } catch {
      return [];
    }
  }

  /** The file as it is, entries that don't read and all: a change writes back what it didn't touch. */
  private saved(): unknown[] {
    if (!existsSync(this.themesFile)) return [];
    let saved: unknown;
    try {
      saved = JSON.parse(readFileSync(this.themesFile, "utf8"));
    } catch {}
    if (!Array.isArray(saved)) throw new ReplyRefusal(`${this.themesFile} doesn't read: fix or remove it`);
    return saved;
  }

  get(): Replies {
    return { ...this.settings(), themes: this.themes() };
  }

  change(change: Partial<Pick<ReplySettings, "format" | "theme">>): Replies {
    const { theme } = change;
    if (theme !== undefined && ![...BUILT_IN_THEMES, ...this.themes().map((t) => t.id)].includes(theme))
      throw new ReplyRefusal(`there's no theme "${theme}"`);
    this.write({ ...this.settings(), ...change });
    return this.get();
  }

  setPrompt(prompt: string): Replies {
    this.write({ ...this.settings(), prompt: prompt.trim() });
    return this.get();
  }

  /** Saves a theme as `name`: over the one with that name or `id`, else a new one. */
  saveTheme(name: string, spec: unknown, id?: string): CustomTheme {
    const named = ThemeName.safeParse(name);
    if (!named.success) throw new ReplyRefusal(named.error.issues.map((i) => i.message).join("; "));
    const drawn = ThemeSpec.safeParse(spec);
    if (!drawn.success)
      throw new ReplyRefusal(drawn.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
    const saved = this.saved();
    const themes = this.themes();
    const same = themes.find((t) => (id ? t.id === id : t.name.toLowerCase() === named.data.toLowerCase()));
    if (id && !same) throw new ReplyRefusal(`there's no theme "${id}"`);
    if (themes.some((t) => t !== same && t.name.toLowerCase() === named.data.toLowerCase()))
      throw new ReplyRefusal(`another theme is called "${named.data}"`);
    if (!same && themes.length >= MAX_THEMES)
      throw new ReplyRefusal(`there are ${MAX_THEMES} themes already: the user can delete one`);
    let made = same?.id ?? `custom-${slug(named.data)}`;
    for (let n = 2; !same && themes.some((t) => t.id === made); n++) made = `custom-${slug(named.data)}-${n}`;
    const theme = { id: made, name: named.data, spec: drawn.data };
    writeJsonFile(this.themesFile, same ? saved.map((t) => (idOf(t) === made ? theme : t)) : [...saved, theme]);
    return theme;
  }

  /** The user's: a theme that was on leaves "no theme". */
  deleteTheme(id: string): Replies {
    writeJsonFile(
      this.themesFile,
      this.saved().filter((t) => idOf(t) !== id),
    );
    if (this.settings().theme === id) this.write({ ...this.settings(), theme: "none" });
    return this.get();
  }

  private write(replies: ReplySettings) {
    editSettings(this.configDir, (raw) => {
      raw.replies = replies;
    });
  }
}

export const repliesRoutes = (setting: RepliesSetting) =>
  new Hono()
    .get("/", (c) => c.json(setting.get()))
    .put("/", withBody(RepliesChange), (c) => {
      try {
        return c.json(setting.change(c.var.body as Partial<ReplySettings>));
      } catch (e) {
        if (e instanceof ReplyRefusal) return c.json({ error: e.message }, 400);
        throw e;
      }
    })
    // The prompt goes into every session's instructions, and a theme is the user's once made.
    .put("/prompt", usersOnly, withBody(PromptChange), (c) =>
      c.json(setting.setPrompt((c.var.body as { prompt: string }).prompt)),
    )
    .delete("/themes/:id", usersOnly, (c) => {
      try {
        return c.json(setting.deleteTheme(c.req.param("id")));
      } catch (e) {
        if (e instanceof ReplyRefusal) return c.json({ error: e.message }, 400);
        throw e;
      }
    });
