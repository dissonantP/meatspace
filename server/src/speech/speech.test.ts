import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Hono } from "hono";
import { afterAll, describe, expect, it } from "vitest";
import { speechRoutes } from "./routes";
import { fakeSpeech } from "./testing";
import { Transcriber } from "./transcriber";

const dir = mkdtempSync(join(tmpdir(), "speech-"));
const worker = resolve(import.meta.dirname, "../../speech-worker.mjs");
const transcriber = new Transcriber(fakeSpeech(join(dir, "speech")), worker);
afterAll(() => {
  transcriber.stop();
  rmSync(dir, { recursive: true, force: true });
});

const pcm = (seconds: number) => new Uint8Array(new Int16Array(16_000 * seconds).fill(100).buffer);

describe("speech to text", () => {
  it("turns a recording into text in its worker, long ones in pieces", async () => {
    expect(await transcriber.transcribe(pcm(2))).toBe("heard 2s");
    expect((await transcriber.transcribe(pcm(60))).match(/heard/g)?.length).toBe(3);
  });

  it("isn't available where it wasn't installed", () => {
    mkdirSync(join(dir, "empty"), { recursive: true });
    writeFileSync(join(dir, "empty", "x"), "");
    expect(new Transcriber(join(dir, "empty"), worker).available()).toBe(false);
  });

  it("is the user's alone", async () => {
    const app = new Hono<{ Variables: { agentSession: string } }>()
      .use(async (c, next) => {
        c.set("agentSession", "an-agent");
        await next();
      })
      .route("/", speechRoutes(transcriber));
    for (const [path, method] of [
      ["/", "GET"],
      ["/warm", "POST"],
      ["/transcribe", "POST"],
    ]) {
      expect((await app.request(path as string, { method })).status).toBe(403);
    }
  });
});
