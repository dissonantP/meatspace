import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { OLDEST_PROTOCOL, PROTOCOL, speaks } from "./versions";
// Read or run by path below: imported so that a change to one runs these (`vitest run --changed`).
import "./adapters.ts?raw";
import "./places.ts?raw";
import "./protocol.ts?raw";
import "./serve.ts?raw";

/** What the two go by when they talk: what they say, how it gets across, and what a server has an adapter started with. */
const FILES = ["protocol.ts", "serve.ts", "places.ts", "adapters.ts"];
/** Those as they were last looked at, without their comments, and the version it is. */
const LOOKED_AT = { protocol: 1, hash: "32b483469102467e" };

// A holder of the version before goes on with a new server, which nothing else here would notice breaking.
test("what the server and the holder say to each other hasn't changed without a look at its version", () => {
  const source = FILES.map((file) => readFileSync(join(import.meta.dirname, file), "utf8")).join("\n");
  const code = source.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "").replace(/\s+/g, " ");
  const hash = createHash("sha256").update(code).digest("hex").slice(0, 16);
  expect(
    { protocol: PROTOCOL, hash },
    `One of ${FILES.join(", ")} changed. If a server of this version still understands a holder of the one before, and the other ` +
      "way round (an optional field, say), only put the new hash here. If not, raise PROTOCOL in ./versions.ts too, " +
      "and either have the server speak both or raise OLDEST_PROTOCOL, which ends every agent at the next deploy.",
  ).toEqual(LOOKED_AT);
});

test("a server speaks to holders from the oldest version it knows to its own", () => {
  expect([OLDEST_PROTOCOL, PROTOCOL].every(speaks)).toBe(true);
  expect(speaks(OLDEST_PROTOCOL - 1)).toBe(false);
  expect(speaks(PROTOCOL + 1)).toBe(false);
});
