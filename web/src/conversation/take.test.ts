import { describe, expect, it, vi } from "vitest";
import { cutAt } from "./cuts";
import { CUTTING, STALLED_MS, Take } from "./take";

const RATE = 16_000;
/** A voice (a square wave) or a pause (a faint hiss), `seconds` of it. */
const sound = (seconds: number, level: number) =>
  Int16Array.from({ length: Math.round(seconds * RATE) }, (_, i) => (i % 20 < 10 ? level : -level));
const speech = (s: number) => sound(s, 8000);
const pause = (s: number) => sound(s, 20);
const join = (...parts: Int16Array[]) => Int16Array.from(parts.flatMap((p) => [...p]));

describe("cutting speech", () => {
  it("cuts in the middle of a pause, once the piece is long enough", () => {
    const said = join(speech(3), pause(1), speech(14), pause(1), speech(2));
    expect(cutAt(said, CUTTING)).toBeCloseTo(18.2 * RATE, -4);
    expect(cutAt(join(speech(14), pause(1)), CUTTING)).toBeUndefined();
  });

  it("cuts speech without a pause before it gets too long", () => {
    const at = cutAt(speech(30), CUTTING) as number;
    expect(at).toBeGreaterThan(20 * RATE - 1);
    expect(at).toBeLessThanOrEqual(25 * RATE);
  });
});

describe("a take", () => {
  const said = join(speech(17), pause(1), speech(4));
  const record = (take: Take) => {
    for (let at = 0; at < said.length; at += RATE / 4) take.hear(said.subarray(at, at + RATE / 4));
    take.keep(said);
  };
  const transcriber = () => vi.fn((pcm: Int16Array) => Promise.resolve({ text: `${Math.round(pcm.length / RATE)}s` }));

  it("recognizes pieces as they're heard, leaving only the rest for the end", async () => {
    const transcribe = transcriber();
    const take = new Take(transcribe);
    record(take);
    expect(transcribe).toHaveBeenCalledTimes(1);
    expect(await take.text()).toMatchObject({ text: "17s 5s", pieces: 1 });
  });

  it("sends the whole recording if a piece was lost, and on every try after", async () => {
    const transcribe = transcriber();
    transcribe.mockRejectedValueOnce(new Error("offline"));
    const take = new Take(transcribe);
    record(take);
    expect(await take.text()).toEqual({ text: "22s" });
    expect(await take.text()).toEqual({ text: "22s" });
  });

  it("sends the whole recording if what was heard isn't what was recorded", async () => {
    const take = new Take(transcriber());
    record(take);
    take.keep(speech(5));
    expect(await take.text()).toEqual({ text: "27s" });
  });

  it("doesn't wait for good on a piece that has stalled", async () => {
    vi.useFakeTimers();
    const transcribe = transcriber();
    transcribe.mockReturnValueOnce(new Promise(() => {}));
    const take = new Take(transcribe);
    record(take);
    const text = take.text();
    await vi.advanceTimersByTimeAsync(STALLED_MS);
    expect(await text).toEqual({ text: "22s" });
    vi.useRealTimers();
  });

  it("recognizes nothing more once dropped", () => {
    const transcribe = transcriber();
    const take = new Take(transcribe);
    take.drop();
    record(take);
    expect(transcribe).not.toHaveBeenCalled();
  });
});
