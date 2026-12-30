import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { siteHere } from "./site-app";
import { workHere } from "./work";

test("the config folder of a Meatspace installed here is out of the other one's reach", async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "meatspace-installed-")));
  const config = join(home, "config", "meatspace");
  mkdirSync(join(config, "data"), { recursive: true });
  mkdirSync(join(home, "project"));
  writeFileSync(join(config, "auth.json"), "secret");
  symlinkSync(join(config, "auth.json"), join(home, "project", "link"));
  const { files, work, allowed } = workHere([home], join(home, "attachments"), undefined, () => config);
  const no = "config folder of the Meatspace";

  expect(() => files(config)).toThrow(no);
  expect(() => allowed(join(config, "data"))).toThrow(no);
  await expect(files(home).readText("config/meatspace/auth.json")).rejects.toThrow(no);
  await expect(files(home).writeText("config/meatspace/settings.json", "{}")).rejects.toThrow(no);
  await expect(files(home).makeFolder("config/meatspace/x")).rejects.toThrow(no);
  await expect(files(join(home, "project")).readText("link", true)).rejects.toThrow(no);
  await expect(work.removeFolder(join(config, "data"))).rejects.toThrow(no);
  await expect(work.removeFolder(join(home, "config"))).rejects.toThrow(no);
  const served = { folders: [home], attachments: join(home, "attachments"), installed: config, storage: "" };
  expect(() => siteHere(served, config, "site")).toThrow(no);
  await files(home).writeText("project/notes.txt", "fine");
  expect(await files(home).readText("project/notes.txt")).toBe("fine");
});
