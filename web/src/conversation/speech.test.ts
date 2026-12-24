import { afterEach, describe, expect, it, vi } from "vitest";
import { createSpeaker } from "./speech";

type Utterance = {
  text: string;
  rate: number;
  onstart?: () => void;
  onboundary?: (e: { charIndex: number }) => void;
  onend?: () => void;
  onerror?: () => void;
};

/** A voice that says nothing until the test moves it on. */
function fakeVoice() {
  const spoken: Utterance[] = [];
  vi.stubGlobal("window", {
    speechSynthesis: { getVoices: () => [], speak: (u: Utterance) => spoken.push(u), cancel: () => {} },
  });
  vi.stubGlobal(
    "SpeechSynthesisUtterance",
    class {
      rate = 1;
      constructor(readonly text: string) {}
    },
  );
  return spoken;
}

const tick = () => new Promise((r) => setTimeout(r));

afterEach(() => vi.unstubAllGlobals());

describe("reading speed", () => {
  it("takes up what's being read again, from the word it had got to, at the new speed", async () => {
    const spoken = fakeVoice();
    const speaker = createSpeaker();
    const started = vi.fn();
    const said = speaker.say("One two three.", started);
    spoken[0]?.onstart?.();
    spoken[0]?.onboundary?.({ charIndex: 4 });
    speaker.setRate(1.4);
    spoken[0]?.onerror?.();
    await tick();
    expect(spoken[1]).toMatchObject({ text: "two three.", rate: 1.4 });
    spoken[1]?.onstart?.();
    spoken[1]?.onend?.();
    expect(await said).toBe("done");
    expect(started).toHaveBeenCalledTimes(1);
  });

  it("stays stopped when stopped", async () => {
    const spoken = fakeVoice();
    const speaker = createSpeaker();
    const said = speaker.say("One two three.");
    speaker.setRate(1.4);
    speaker.stop();
    expect(await said).toBe("stopped");
    expect(spoken).toHaveLength(1);
  });
});
