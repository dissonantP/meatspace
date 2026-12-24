import { describe, expect, it } from "vitest";
import { voiceChoices } from "./voices";

const voice = (name: string, lang: string, localService = true) =>
  ({ name, lang, localService, voiceURI: `${name} ${lang} ${localService}` }) as SpeechSynthesisVoice;

describe("the voices to pick from", () => {
  it("are the English ones on the device, each under its own readable name", () => {
    const choices = voiceChoices([
      voice("Samantha", "en-US"),
      voice("Cloud", "en-US", false),
      voice("Amelie", "fr-FR"),
      voice("en-gb-x-rjs-local", "en_GB"),
      voice("en-gb-x-gba-local", "en_GB"),
    ]);
    expect(choices.map((c) => c.label)).toEqual(["Samantha", "British English", "British English, voice 2"]);
  });
});
