import { pieces } from "./speakable";

/** done: said it all. stopped: `stop` was called. interrupted: something else took the audio. */
export type Spoken = "done" | "stopped" | "interrupted";

/** The browser's own speech, with a voice on the device where it has one, so the text stays there. */
export function createSpeaker() {
  const synth = window.speechSynthesis;
  let finish: ((how: Spoken) => void) | undefined;

  const voice = () => {
    const local = synth.getVoices().filter((v) => v.localService && v.lang.startsWith("en"));
    return local.find((v) => v.default) ?? local[0];
  };

  const piece = (text: string) =>
    new Promise<Spoken>((resolve) => {
      const utterance = new SpeechSynthesisUtterance(text);
      const chosen = voice();
      if (chosen) utterance.voice = chosen;
      utterance.lang = chosen?.lang ?? "en-US";
      // Android sometimes never says an utterance ended.
      const overdue = setTimeout(() => end("interrupted"), 8000 + text.length * 150);
      const end = (how: Spoken) => {
        clearTimeout(overdue);
        finish = undefined;
        resolve(how);
      };
      finish = end;
      utterance.onend = () => end("done");
      utterance.onerror = () => end("interrupted");
      synth.speak(utterance);
    });

  return {
    /** Lets later speech play: browsers want the first from a tap. */
    unlock: () => synth.speak(new SpeechSynthesisUtterance("")),
    async say(text: string): Promise<Spoken> {
      let stopped = false;
      this.stop = () => {
        stopped = true;
        finish?.("stopped");
        synth.cancel();
      };
      for (const part of pieces(text)) {
        const how = await piece(part);
        if (stopped) return "stopped";
        if (how !== "done") return how;
      }
      return "done";
    },
    stop: () => {},
  };
}
