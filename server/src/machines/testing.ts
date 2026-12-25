import { Hono } from "hono";
import type { z } from "zod";
import { workRoutes } from "../client/work";
import { type AnswerLimits, type LinkRequest, readAnswer } from "./link";
import type { Machines } from "./machines";
import { machineWork } from "./work";

/** What Meatspace does on a machine whose client allows `folders`, with nothing but the connection left out. */
export function clientWork(folders: string[], attachments = "/nonexistent") {
  const app = new Hono().route("/work", workRoutes(folders, attachments));
  const fetch = async (_: string, path: string, init?: LinkRequest) => app.request(path, init as RequestInit);
  const ask = async <T>(
    name: string,
    path: string,
    schema: z.ZodType<T>,
    init?: LinkRequest,
    limits?: AnswerLimits,
  ) => {
    const text = await readAnswer(await fetch(name, path, init), path, limits?.bytes);
    return schema.parse(text ? JSON.parse(text) : undefined);
  };
  return machineWork({ ask, fetch } as unknown as Machines, "box");
}
