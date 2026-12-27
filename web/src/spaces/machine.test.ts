import type { SpaceTree } from "@meatspace/shared";
import { describe, expect, it } from "vitest";
import { machineCodes } from "./machine";
import { spacesFrom } from "./spaces";

describe("machineCodes", () => {
  it("is each machine's first letter", () => {
    expect(machineCodes(["debian", "sprite-build"])).toEqual(
      new Map([
        ["debian", "D"],
        ["sprite-build", "S"],
      ]),
    );
  });

  it("adds the first letter that tells apart machines starting alike", () => {
    const codes = machineCodes(["sprite-build", "sprite-test", "server"]);
    expect(["sprite-build", "sprite-test", "server"].map((n) => codes.get(n))).toEqual(["Sb", "St", "Se"]);
  });

  it("never gives two machines one code", () => {
    for (const names of [
      ["sprite-api-1", "sprite-api-2", "sprite-web-1", "sprite-web-2"],
      ["sprite-a", "sprite-b", "sa"],
    ])
      expect(new Set(machineCodes(names).values()).size).toBe(names.length);
  });
});

describe("spacesFrom", () => {
  it("gives a code to the spaces on other machines only", () => {
    const node = (id: string, host?: string, children: unknown[] = []) =>
      ({ id, name: id, state: "idle", newUpdates: false, settings: { ...(host && { host }) }, children }) as SpaceTree;
    const spaces = spacesFrom(node("home", undefined, [node("a", "local"), node("b", "debian")]));
    expect(spaces.map((s) => s.machineCode)).toEqual([undefined, undefined, "D"]);
  });
});
