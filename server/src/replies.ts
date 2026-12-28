import { type Replies, RepliesChange } from "@meatspace/shared";
import { Hono } from "hono";
import { withBody } from "./http";
import { editSettings, loadSettings } from "./settings";

/** settings.json's `replies`, read on every call so a change applies at once. */
export class RepliesSetting {
  constructor(private readonly configDir: string) {}

  get(): Replies {
    return loadSettings(this.configDir).replies;
  }

  change(change: Partial<Replies>): Replies {
    const replies = { ...this.get(), ...change };
    editSettings(this.configDir, (raw) => {
      raw.replies = replies;
    });
    return replies;
  }
}

export const repliesRoutes = (setting: RepliesSetting) =>
  new Hono()
    .get("/", (c) => c.json(setting.get()))
    .put("/", withBody(RepliesChange), (c) => c.json(setting.change(c.var.body as Partial<Replies>)));
