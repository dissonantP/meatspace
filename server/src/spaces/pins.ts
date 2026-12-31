import { movePin, Pin, SpaceTab } from "@meatspace/shared";
import { Hono } from "hono";
import { z } from "zod";
import { addNew, type SpaceState } from "../handover/state";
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

  /** See handover/state.ts. */
  handover(): SpaceState<Pin[]> {
    const keep = (pins: Pin[]) =>
      editSettings(this.configDir, (raw) => {
        raw.pins = pins;
      });
    return {
      schema: z.array(Pin),
      export: ({ spaces }) => this.get().filter((p) => spaces.has(p.space)),
      import: (part, { spaces }) => {
        const arriving = part.filter((p) => spaces.has(p.space));
        keep(addNew(this.get(), arriving, (p) => `${p.space}/${p.tab}`));
      },
      drop: ({ spaces }) => keep(this.get().filter((p) => !spaces.has(p.space))),
    };
  }
}

const Move = z.object({ pin: Pin, over: Pin });

const same = (a: Pin, b: Pin) => a.space === b.space && a.tab === b.tab;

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
    .post("/move", withBody(Move), (c) =>
      c.json(reply(setting.change(exists, (pins) => movePin(pins, c.var.body.pin, c.var.body.over)))),
    );
}
