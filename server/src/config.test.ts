import { expect, test } from "vitest";
import { dropOwnSettings } from "./config";

test("the server's own settings don't reach what it starts; the markers sessions use stay", () => {
  const env = {
    MEATSPACE: "1",
    MEATSTICK: "1",
    MEATSPACE_NODE: "/node",
    MEATSPACE_ADDR: "a",
    MEATSTICK_ALLOWED_SOURCE: "b",
    MEATSPACE_CONFIG: "c",
    PATH: "p",
  };
  dropOwnSettings(env);
  expect(env).toEqual({ MEATSPACE: "1", MEATSTICK: "1", MEATSPACE_NODE: "/node", PATH: "p" });
});
