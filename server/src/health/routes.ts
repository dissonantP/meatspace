import type { HealthResponse } from "@meatspace/shared";
import { Hono } from "hono";
import { lifecycle } from "./lifecycle";

export const healthRoutes = new Hono().get("/", (c) =>
  c.json({
    status: "ok",
    bootId: lifecycle.bootId,
    ...(lifecycle.restarting && { restarting: true }),
    ...(lifecycle.onHold && { onHold: true }),
    ...(lifecycle.waiting && { waiting: lifecycle.waiting }),
  } satisfies HealthResponse),
);
