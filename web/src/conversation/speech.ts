import { pieces } from "./speakable";
import { deviceVoices, voiceId } from "./voices";

/** done: said it all. stopped: `stop` was called. interrupted: something else took the audio. */
export type Spoken = "done" | "stopped" | "interrupted";

/** The browser's own speech, with a voice on the device where it has one, so the text stays there. */
export function createSpeaker() {
  const synth = window.speechSynthesis;
  let finish: ((how: Spoken | number) => void) | undefined;

  let picked = "";
  const voice = () => {
    const local = deviceVoices(synth.getVoices());
    return local.find((v) => voiceId(v) === picked) ?? local.find((v) => v.default) ?? local[0];
  };

  let rate = 1;
  /** Ends the piece being said, so it's taken up again from where it got to. */
  let redo: (() => void) | undefined;

  /** Says one piece; a number is where in it to go on from, at the new speed. */
  const piece = (text: string, started: () => void) =>
    new Promise<Spoken | number>((resolve) => {
      const utterance = new SpeechSynthesisUtterance(text);
      const chosen = voice();
      if (chosen) utterance.voice = chosen;
      utterance.lang = chosen?.lang ?? "en-US";
      utterance.rate = rate;
      // Where the voice has got to, on browsers that tell; else the piece starts over.
      let at = 0;
      // Android sometimes never says an utterance ended.
      const overdue = setTimeout(() => end("interrupted"), 8000 + (text.length * 150) / Math.min(rate, 1));
      const end = (how: Spoken | number) => {
        clearTimeout(overdue);
        // A cancelled utterance reports late, when the next one may be under way.
        if (finish === end) {
          finish = undefined;
          redo = undefined;
        }
        resolve(how);
      };
      finish = end;
      redo = () => {
        end(at);
        synth.cancel();
      };
      utterance.onstart = started;
      utterance.onboundary = (e) => {
        at = e.charIndex;
      };
      utterance.onend = () => end("done");
      utterance.onerror = () => end("interrupted");
      synth.speak(utterance);
    });

  return {
    /** Lets later speech play: browsers want the first from a tap. */
    unlock: () => synth.speak(new SpeechSynthesisUtterance("")),
    /** Which of the device's voices reads; empty, or one that's gone, for its default. */
    setVoice(id: string) {
      picked = id;
    },
    /** How fast to read, from what's being read on. */
    setRate(next: number) {
      if (next === rate) return;
      rate = next;
      redo?.();
    },
    /** `started` is called when the voice does. */
    async say(text: string, started?: () => void): Promise<Spoken> {
      let stopped = false;
      this.stop = () => {
        stopped = true;
        finish?.("stopped");
        synth.cancel();
      };
      const begun = () => {
        started?.();
        started = undefined;
      };
      for (let part of pieces(text)) {
        let how = await piece(part, begun);
        while (typeof how === "number" && !stopped) {
          part = part.slice(how);
          how = await piece(part, begun);
        }
        if (stopped || typeof how === "number") return "stopped";
        if (how !== "done") return how;
      }
      return "done";
    },
    stop: () => {},
  };
}
