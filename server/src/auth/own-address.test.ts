import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Context } from "hono";
import { expect, test } from "vitest";
import { OwnAddress } from "./own-address";

const request = (headers: Record<string, string>) =>
  ({ req: { header: (name: string) => headers[name] } }) as unknown as Context;
const from = (origin: string) => request({ "sec-fetch-site": "same-origin", origin });

test("keeps the https address the user's browser is on, over a restart", () => {
  const dir = mkdtempSync(join(tmpdir(), "own-address-"));
  const own = new OwnAddress(dir);
  expect(own.get()).toBeUndefined();
  own.seen(request({ "sec-fetch-site": "same-origin", referer: "https://one.example.com/admin/links" }));
  expect(new OwnAddress(dir).get()).toBe("https://one.example.com");
});

test("another address takes its place only at a sign-in", () => {
  const own = new OwnAddress(mkdtempSync(join(tmpdir(), "own-address-")));
  own.seen(from("https://one.example.com"));
  own.seen(from("https://two.example.com"));
  expect(own.get()).toBe("https://one.example.com");
  own.seen(from("https://two.example.com"), { signIn: true });
  expect(own.get()).toBe("https://two.example.com");
});

test("takes nothing from http, this machine, another site's page or something that isn't a browser", () => {
  const own = new OwnAddress(mkdtempSync(join(tmpdir(), "own-address-")));
  own.seen(from("http://one.example.com"));
  own.seen(from("https://localhost:8443"));
  own.seen(from("https://127.0.0.1"));
  own.seen(request({ "sec-fetch-site": "same-site", origin: "https://one.example.com" }));
  own.seen(request({ origin: "https://one.example.com" }));
  expect(own.get()).toBeUndefined();
});
