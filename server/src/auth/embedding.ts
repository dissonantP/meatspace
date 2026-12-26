import { MayEmbedSetting } from "@meatspace/shared";
import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { withBody } from "../http";
import { editSettings, loadSettings } from "../settings";
import { errorResponses } from "../spaces/routes";
import { usersOnly } from "./middleware";

/** The other addresses whose pages may show Meatspace in a frame: settings.json's `mayEmbed`, none at first. */
export class MayEmbed {
  constructor(private readonly configDir: string) {}

  /** Those a browser is told of now: none while settings.json can't be read, as when it's being edited by hand. */
  now(): string[] {
    try {
      return this.get();
    } catch {
      return [];
    }
  }

  get(): string[] {
    return loadSettings(this.configDir).mayEmbed;
  }

  set(origins: string[]): string[] {
    editSettings(this.configDir, (raw) => {
      raw.mayEmbed = [...new Set(origins)];
    });
    return this.get();
  }
}

/** Changing it is the user's: who may frame Meatspace can trick them into clicking in it. */
export const mayEmbedRoutes = (setting: MayEmbed) =>
  new Hono()
    .onError(errorResponses)
    .get("/", (c) => c.json({ origins: setting.get() }))
    .put("/", usersOnly, withBody(MayEmbedSetting), (c) => c.json({ origins: setting.set(c.var.body.origins) }));

/**
 * Has browsers show what's answered only in Meatspace's own frames (its Sites embed the chat) and those of `origins`.
 * A policy of its own, beside any the answer has: a browser keeps to all of them.
 */
export const framedOnlyBy = (origins: () => string[]) =>
  createMiddleware(async (c, next) => {
    await next();
    c.header("content-security-policy", ["frame-ancestors 'self'", ...origins()].join(" "), { append: true });
  });
