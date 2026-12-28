import { ShortcutChange, ShortcutId, type Shortcuts } from "@meatspace/shared";
import { Hono } from "hono";
import type { z } from "zod";
import { usersOnly } from "./auth/middleware";
import { withBody } from "./http";
import { editSettings, loadSettings } from "./settings";

/** settings.json's `shortcuts`: the keyboard shortcuts the user changed, read on every call. */
export class ShortcutsSetting {
  constructor(private readonly configDir: string) {}

  get(): Shortcuts {
    return loadSettings(this.configDir).shortcuts;
  }

  change(id: ShortcutId, keys: string[] | null): Shortcuts {
    const shortcuts = { ...this.get() };
    if (keys) shortcuts[id] = keys;
    else delete shortcuts[id];
    editSettings(this.configDir, (raw) => {
      raw.shortcuts = shortcuts;
    });
    return shortcuts;
  }
}

/** /api/settings/shortcuts: one shortcut per change, so a device with old keys can't undo another's. */
export const shortcutsRoutes = (setting: ShortcutsSetting) =>
  new Hono()
    .get("/", (c) => c.json(setting.get()))
    // The keys are the user's own: an agent giving them others would change what typing does.
    .put("/:id", usersOnly, withBody(ShortcutChange), (c) => {
      const id = ShortcutId.safeParse(c.req.param("id"));
      if (!id.success) return c.json({ error: "no such shortcut" }, 404);
      return c.json(setting.change(id.data, (c.var.body as z.infer<typeof ShortcutChange>).keys));
    });
