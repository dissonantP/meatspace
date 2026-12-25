import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { SpaceId } from "@meatspace/shared";
import { Hono } from "hono";
import { z } from "zod";
import { safeName } from "../agents/attachments";
import { withQuery } from "../http";

/** Where files attached to messages are kept on this machine, a folder for each space; the same place as over SSH. */
export function attachmentsFolder(): string {
  const folder = join(homedir(), ".meatspace", "attachments");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  return realpathSync(folder);
}

/** `POST /attachments/<space>?name=…` with the file as its body: saves it under that name, or one like it if that's taken, and says where. */
export const attachmentRoutes = (folder: string) =>
  new Hono().post("/:space", withQuery(z.object({ name: z.string() })), async (c) => {
    const space = SpaceId.safeParse(c.req.param("space"));
    if (!space.success) return c.json({ error: "invalid space id" }, 400);
    const dir = join(folder, space.data);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const [stem, ext] = safeName(c.var.query.name);
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    for (let i = 1; ; i++) {
      const path = join(dir, `${stem}${i > 1 ? `-${i}` : ""}${ext}`);
      try {
        writeFileSync(path, bytes, { flag: "wx", mode: 0o600 });
        return c.json({ path }, 201);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      }
    }
  });
