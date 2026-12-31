import { expect, test } from "vitest";
import { hardToRead, PRESETS } from "./schemes";

test("the presets' text reads, and text too close to what's under it is named", () => {
  for (const [id, scheme] of Object.entries(PRESETS)) expect(hardToRead(scheme.colors), id).toEqual([]);
  const { colors } = PRESETS.swiss;
  expect(hardToRead({ ...colors, fg: colors.bg })).toEqual(["Text"]);
  // A color that's mostly see-through counts as what's behind it.
  expect(hardToRead({ ...colors, muted: "#ffffff10" })).toEqual(["Muted text"]);
  expect(hardToRead({ ...colors, sheet: "#777777" })).toEqual(["Chat answers"]);
});
