import { useEffect, useState } from "react";

/** What the sample says when a voice is tried. */
export const SAMPLE = "This is how I'll read replies to you.";

export const voiceId = (v: SpeechSynthesisVoice) => v.voiceURI || v.name;

/** The English voices on the device itself: the others would send what's read elsewhere. */
export const deviceVoices = (all: SpeechSynthesisVoice[]) =>
  all.filter((v) => v.localService && v.lang.toLowerCase().startsWith("en"));

/** A voice named by its code, as some phones do (`en-us-x-sfg-local`). */
const CODE = /^[a-z]{2,3}[-_]/;

const languageName = (lang: string) => {
  const tag = lang.replace("_", "-");
  try {
    return new Intl.DisplayNames(["en"], { type: "language" }).of(tag) ?? tag;
  } catch {
    return tag;
  }
};

/** The voices to pick from, each under a name that says something and is its own. */
export function voiceChoices(all: SpeechSynthesisVoice[]): { id: string; label: string }[] {
  const seen = new Map<string, number>();
  return deviceVoices(all).map((v) => {
    const name = CODE.test(v.name) ? languageName(v.lang) : v.name;
    const n = (seen.get(name) ?? 0) + 1;
    seen.set(name, n);
    return { id: voiceId(v), label: n > 1 ? `${name}, voice ${n}` : name };
  });
}

/** The device's voices, which a browser may only have some time after the page. */
export function useVoices() {
  const [voices, setVoices] = useState(() => voiceChoices(window.speechSynthesis.getVoices()));
  useEffect(() => {
    const synth = window.speechSynthesis;
    const read = () => setVoices(voiceChoices(synth.getVoices()));
    synth.addEventListener?.("voiceschanged", read);
    read();
    return () => synth.removeEventListener?.("voiceschanged", read);
  }, []);
  return voices;
}
