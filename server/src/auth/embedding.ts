import { MayEmbedSetting } from "@meatspace/shared";
import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { withBody } from "../http";
import { editSettings, loadSettings } from "../settings";
import { errorResponses } from "../spaces/routes";
import { usersOnly } from "./middleware";

/**
 * Who else may show Meatspace in a frame: the addresses in settings.json's `mayEmbed`, none at first,
 * or any website once `anyMayEmbed` is on.
 */
export class MayEmbed {
  constructor(private readonly configDir: string) {}

  /** As a browser is told now: none while settings.json can't be read, as when it's being edited by hand. */
  now(): MayEmbedSetting {
    try {
      return this.get();
    } catch {
      return { origins: [], anyone: false };
    }
  }

  get(): MayEmbedSetting {
    const { mayEmbed, anyMayEmbed } = loadSettings(this.configDir);
    return { origins: mayEmbed, anyone: anyMayEmbed };
  }

  /** Changes what's given and leaves the rest. */
  set({ origins, anyone }: Partial<MayEmbedSetting>): MayEmbedSetting {
    editSettings(this.configDir, (raw) => {
      if (origins) raw.mayEmbed = [...new Set(origins)];
      if (anyone !== undefined) raw.anyMayEmbed = anyone;
    });
    return this.get();
  }
}

/** Changing it is the user's: who may frame Meatspace can trick them into clicking in it. */
export const mayEmbedRoutes = (setting: MayEmbed) =>
  new Hono()
    .onError(errorResponses)
    .get("/", (c) => c.json(setting.get()))
    .put("/", usersOnly, withBody(MayEmbedSetting.partial()), (c) => c.json(setting.set(c.var.body)));

/**
 * Has browsers show what's answered only in Meatspace's own frames (its Sites embed the chat) and those of the
 * origins `setting` lists; while anyone may, it says nothing.
 * A policy of its own, beside any the answer has: a browser keeps to all of them.
 */
export const framedOnlyBy = (setting: () => MayEmbedSetting) =>
  createMiddleware(async (c, next) => {
    await next();
    const { origins, anyone } = setting();
    if (anyone) return;
    c.header("content-security-policy", ["frame-ancestors 'self'", ...origins].join(" "), { append: true });
  });
