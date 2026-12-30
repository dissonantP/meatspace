import { expect, test } from "vitest";
import { atLink } from "./address";

test("a name from a linked Meatspace can't step out of its address", () => {
  const space = "/api/spaces/laaaaaaaaaa~s1";
  expect(atLink(`${space}/docs/a/b`)).toBe("/api/linked/laaaaaaaaaa/api/spaces/s1/docs/a/b");
  for (const name of ["../../own", "a/%2e%2E/b", ".", "x/.."]) {
    expect(atLink(`${space}/docs/${name}`)).toBe("/api/linked/unaddressable");
  }
  expect(atLink("/api/spaces/own/docs/a")).toBe("/api/spaces/own/docs/a");
});
