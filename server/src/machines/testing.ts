import { Hono } from "hono";
import type { z } from "zod";
import { workRoutes } from "../client/work";
import { type AnswerLimits, type LinkRequest, readAnswer } from "./link";
import type { Machines } from "./machines";
import { machineRecords, machineWork } from "./work";
import type { MachineRecords } from "./work-api";

/** What Meatspace does on a machine whose client allows `folders`, with nothing but the connection left out. */
export const clientWork = (folders: string[], attachments = "/nonexistent") =>
  machineWork(clientMachines(folders, attachments), "box");

/** `records` as the server gets them from a machine, likewise. */
export const clientRecords = (records: MachineRecords) =>
  machineRecords(clientMachines([], "/nonexistent", records), "box");

function clientMachines(folders: string[], attachments: string, records = {} as MachineRecords): Machines {
  const app = new Hono().route("/work", workRoutes(folders, attachments, records));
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
  return { ask, fetch } as unknown as Machines;
}
