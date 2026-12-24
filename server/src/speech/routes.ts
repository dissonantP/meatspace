import { ExchangeTiming } from "@meatspace/shared";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { usersOnly } from "../auth/middleware";
import { withBody } from "../http";
import type { TimingLog } from "./timings";
import type { Transcriber } from "./transcriber";

/** About ten minutes of 16 kHz 16-bit speech. */
const MAX_BYTES = 20 * 1024 * 1024;

/**
 * Speech to text for conversation mode, under /api/speech. The user's alone: what's said there becomes
 * their messages and answers. The recording stays on this machine and isn't kept.
 */
export const speechRoutes = (transcriber: Transcriber, timings?: TimingLog) =>
  new Hono()
    .get("/", usersOnly, (c) => c.json({ available: transcriber.available() }))
    .post("/warm", usersOnly, (c) => {
      transcriber.warm();
      return c.body(null, 204);
    })
    .post("/timings", usersOnly, bodyLimit({ maxSize: 16 * 1024 }), withBody(ExchangeTiming), async (c) => {
      await timings?.add(c.var.body);
      return c.body(null, 204);
    })
    .post("/transcribe", usersOnly, bodyLimit({ maxSize: MAX_BYTES }), async (c) => {
      if (!transcriber.available()) return c.json({ error: "speech recognition isn't installed" }, 404);
      const pcm = new Uint8Array(await c.req.arrayBuffer());
      const loading = !transcriber.loaded();
      const from = performance.now();
      try {
        const text = await transcriber.transcribe(pcm);
        return c.json({ text, ms: Math.round(performance.now() - from), loading });
      } catch (e) {
        console.error("speech:", e);
        return c.json({ error: "speech recognition failed" }, 500);
      }
    });
