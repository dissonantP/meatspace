import { once } from "node:events";
import { createServer } from "node:http";
import { expect, test } from "vitest";
import { guardSource, isAllowedSource } from "./source-guard";

test("matches the allowed address, also in IPv4-mapped form", () => {
  expect(isAllowedSource("10.0.0.2", "10.0.0.2")).toBe(true);
  expect(isAllowedSource("::ffff:10.0.0.2", "10.0.0.2")).toBe(true);
  expect(isAllowedSource("10.0.0.3", "10.0.0.2")).toBe(false);
  expect(isAllowedSource(undefined, "10.0.0.2")).toBe(false);
});

test("an HTTP server drops requests from other sources unanswered", async () => {
  const server = createServer((_req, res) => res.end("served"));
  guardSource(server, "10.0.0.2");
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  try {
    await expect(fetch(`http://127.0.0.1:${address.port}/`)).rejects.toThrow();
  } finally {
    server.close();
  }
});
