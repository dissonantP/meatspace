import { arch, platform, release } from "node:os";
import type { ClientStatus } from "@meatspace/shared";
import { Hono } from "hono";
import type { ClientConfig } from "./config";

/** Everything the server can ask of this machine. A request that isn't here is a 404. */
export const clientApp = (config: ClientConfig) =>
  new Hono().get("/status", (c) =>
    c.json({
      platform: `${platform()} ${release()} ${arch()}`,
      folders: config.folders,
      terminals: config.terminals,
    } satisfies ClientStatus),
  );
