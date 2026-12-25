import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { clientDownloads } from "./downloads";

test("gives out what was packed, and says so when nothing was", async () => {
  const folder = mkdtempSync(join(tmpdir(), "packed-"));
  const app = clientDownloads(folder);
  expect((await app.request("/install.sh")).status).toBe(404);
  writeFileSync(join(folder, "install.sh"), "#!/bin/sh\n");
  writeFileSync(join(folder, "release"), '{"release":7}\n');
  writeFileSync(join(folder, "other"), "x");
  const res = await app.request("/install.sh");
  expect([res.status, res.headers.get("content-type"), await res.text()]).toEqual([
    200,
    "text/x-shellscript; charset=utf-8",
    "#!/bin/sh\n",
  ]);
  expect(await (await app.request("/release")).json()).toEqual({ release: 7 });
  // Nothing else of the folder's.
  expect((await app.request("/other")).status).toBe(404);
});
