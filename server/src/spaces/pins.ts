import { Pin, SpaceTab } from "@meatspace/shared";
import { Hono } from "hono";
import { z } from "zod";
import { withBody } from "../http";
import { editSettings, loadSettings } from "../settings";

/** settings.json's `pins`. Each change drops those of spaces that are gone. */
export class PinsSetting {
  constructor(private readonly configDir: string) {}

  get(): Pin[] {
    return loadSettings(this.configDir).pins;
  }

  change(exists: (space: string) => boolean, edit: (pins: Pin[]) => Pin[]): Pin[] {
    const pins = edit(this.get().filter((p) => exists(p.space)));
    editSettings(this.configDir, (raw) => {
      raw.pins = pins;
    });
    return pins;
  }
}

const Swap = z.object({ a: Pin, b: Pin });

const same = (a: Pin, b: Pin) => a.space === b.space && a.tab === b.tab;

/** `pins` with the two trading places; as it was if either isn't in it. */
function swapped(pins: Pin[], a: Pin, b: Pin) {
  const has = (pin: Pin) => pins.some((p) => same(p, pin));
  return has(a) && has(b) ? pins.map((p) => (same(p, a) ? b : same(p, b) ? a : p)) : pins;
}

/** /api/settings/pins: one pin per change, so a device with an old list can't undo another's. */
export function pinRoutes(setting: PinsSetting, exists: (space: string) => boolean) {
  const reply = (pins: Pin[]) => ({ pins });
  const without = (pins: Pin[], pin: Pin) => pins.filter((p) => !same(p, pin));
  return new Hono()
    .get("/", (c) => c.json(reply(setting.get().filter((p) => exists(p.space)))))
    .put("/:space/:tab", (c) => {
      const space = c.req.param("space");
      const tab = SpaceTab.safeParse(c.req.param("tab"));
      if (!tab.success || !exists(space)) return c.json({ error: "no such space or tab" }, 404);
      const pin = { space, tab: tab.data };
      const added = (pins: Pin[]) => (pins.some((p) => same(p, pin)) ? pins : [...pins, pin]);
      return c.json(reply(setting.change(exists, added)));
    })
    .delete("/:space/:tab", (c) => {
      const tab = SpaceTab.safeParse(c.req.param("tab"));
      if (!tab.success) return c.json({ error: "no such tab" }, 404);
      const pin = { space: c.req.param("space"), tab: tab.data };
      return c.json(reply(setting.change(exists, (pins) => without(pins, pin))));
    })
    .post("/swap", withBody(Swap), (c) =>
      c.json(reply(setting.change(exists, (pins) => swapped(pins, c.var.body.a, c.var.body.b)))),
    );
}
