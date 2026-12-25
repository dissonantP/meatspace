import { mkdirSync, mkdtempSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { TerminalRequestError } from "../terminals/backend";
import { commandWork } from "./work";

test("a shell on another host starts in a folder there, a link to one too", async () => {
  const root = mkdtempSync(join(tmpdir(), "host-work-"));
  mkdirSync(join(root, "real"));
  symlinkSync(join(root, "real"), join(root, "link"));
  const work = commandWork(["env"]);
  expect((await work.shell(join(root, "link"))).cwd).toBe(join(root, "link"));
  await expect(work.shell(join(root, "none"))).rejects.toThrow(TerminalRequestError);
  // A host that can't be reached, as ssh says it.
  await expect(commandWork(["sh", "-c", "exit 255"]).shell(root)).rejects.toThrow(TerminalRequestError);
});
