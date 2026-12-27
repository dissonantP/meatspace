import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { released, startHold } from "./on-hold";

function folders() {
  const config = mkdtempSync(join(tmpdir(), "meatspace-hold-"));
  const data = join(config, "data");
  mkdirSync(data);
  return { config, data, marker: join(config, "on-hold") };
}

test("the file puts it on hold at each start; the one after knows when that began, until it's released", async () => {
  const { config, data, marker } = folders();
  expect(startHold(config, data)).toEqual({ onHold: false });
  writeFileSync(marker, "");
  const before = new Date().toISOString();
  expect(startHold(config, data)).toEqual({ onHold: true });
  const after = new Date().toISOString();
  expect(startHold(config, data)).toEqual({ onHold: true });
  rmSync(marker);
  const { onHold, heldSince = "", releasing } = startHold(config, data);
  expect({ onHold, releasing }).toEqual({ onHold: false, releasing: true });
  expect(heldSince >= before && heldSince <= after).toBe(true);
  released(data, heldSince);
  expect(startHold(config, data)).toEqual({ onHold: false, heldSince });
  // Another hold has a time of its own.
  writeFileSync(marker, "");
  await new Promise((r) => setTimeout(r, 5));
  startHold(config, data);
  rmSync(marker);
  const again = startHold(config, data);
  expect(again.releasing).toBe(true);
  expect((again.heldSince ?? "") > heldSince).toBe(true);
});

test("a link that leads nowhere counts as the file, and not being able to tell stops the start", () => {
  const { config, data, marker } = folders();
  symlinkSync(join(config, "gone"), marker);
  expect(startHold(config, data)).toEqual({ onHold: true });
  const file = join(config, "a-file");
  writeFileSync(file, "");
  expect(() => startHold(file, data)).toThrow();
  writeFileSync(join(data, "held-since.json"), "{");
  expect(() => startHold(config, data)).toThrow();
  expect(existsSync(marker)).toBe(false);
});
