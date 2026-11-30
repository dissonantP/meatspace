import { CreateSubscriptionRequest } from "@meatspace/shared";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { ZodError } from "zod";
import { withBody } from "../http";
import { SubscriptionError, SubscriptionNotFoundError, type Subscriptions } from "./subscriptions";

/** Subscriptions under /api/subscriptions: list (built-in ones too), create and remove. */
export const subscriptionRoutes = (subscriptions: Subscriptions) =>
  new Hono()
    .onError((e, c) => {
      if (e instanceof ZodError) return c.json({ error: e.issues[0]?.message ?? "invalid request body" }, 400);
      if (e instanceof SubscriptionError) return c.json({ error: e.message }, 400);
      if (e instanceof SubscriptionNotFoundError) return c.json({ error: e.message }, 404);
      if (e instanceof HTTPException) return c.json({ error: e.message }, e.status);
      throw e;
    })
    .get("/", (c) => c.json(subscriptions.list()))
    .post("/", withBody(CreateSubscriptionRequest), async (c) => c.json(subscriptions.create(c.var.body), 201))
    .delete("/:id", (c) => {
      subscriptions.remove(c.req.param("id"));
      return c.body(null, 204);
    });
