import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Hono } from "hono";
import { afterAll, describe, expect, it, vi } from "vitest";
import { speechRoutes } from "./routes";
import { fakeSpeech } from "./testing";
import { TimingLog } from "./timings";
import { Transcriber } from "./transcriber";
// Read or run by path below: imported so that a change to one runs these (`vitest run --changed`).
import "../../speech-worker.mjs?raw";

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

  it("writes a line per exchange, and none with words in it", async () => {
    const file = join(dir, "timings.jsonl");
    const app = new Hono().route("/", speechRoutes(transcriber, new TimingLog(file)));
    const post = (body: object) => app.request("/timings", { method: "POST", body: JSON.stringify(body) });
    const line = { space: "s", replies: 1, requests: [], end: "mic", mic: 900 };
    expect((await post(line)).status).toBe(204);
    expect((await post({ ...line, heard: "words" })).ok).toBe(false);
    const [written, ...more] = readFileSync(file, "utf8").trim().split("\n");
    expect(more).toEqual([]);
    expect(JSON.parse(written ?? "")).toMatchObject({ ...line, at: expect.any(String) });
  });

  it("doesn't fail over a line it can't write", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await new TimingLog(dir).add({ space: "s", replies: 0, requests: [], end: "closed" });
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  it("says how long recognizing took, and whether the model had to load", async () => {
    const fresh = new Transcriber(join(dir, "speech"), worker);
    const app = new Hono().route("/", speechRoutes(fresh));
    const post = async () => (await app.request("/transcribe", { method: "POST", body: pcm(1) })).json();
    expect(await post()).toMatchObject({ text: "heard 1s", ms: expect.any(Number), loading: true });
    expect(await post()).toMatchObject({ loading: false });
    fresh.stop();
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
      ["/timings", "POST"],
    ]) {
      expect((await app.request(path as string, { method })).status).toBe(403);
    }
  });
});
