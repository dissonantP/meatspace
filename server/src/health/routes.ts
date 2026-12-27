import type { HealthResponse } from "@meatspace/shared";
import { Hono } from "hono";
import { meatspaceHost, storedHost } from "../agents/off-machine";
import { lifecycle } from "./lifecycle";

export const healthRoutes = new Hono().get("/", (c) =>
  c.json({
    status: "ok",
    bootId: lifecycle.bootId,
    ...storedHost(meatspaceHost()),
    ...(lifecycle.restarting && { restarting: true }),
    ...(lifecycle.onHold && { onHold: true }),
    ...(lifecycle.waiting && { waiting: lifecycle.waiting }),
  } satisfies HealthResponse),
);
