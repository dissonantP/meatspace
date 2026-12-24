import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * A stand-in for scripts/install-speech.sh's folder, for tests: an engine that "hears" `said.txt`,
 * read at each recording, or else how long the audio was. Returns `dir`.
 */
export function fakeSpeech(dir: string) {
  const engine = join(dir, "node_modules", "sherpa-onnx-node");
  mkdirSync(engine, { recursive: true });
  mkdirSync(join(dir, "model"), { recursive: true });
  writeFileSync(join(dir, "package.json"), "{}");
  writeFileSync(join(dir, "model", "tokens.txt"), "");
  writeFileSync(
    join(engine, "index.js"),
    `const fs = require("node:fs");
exports.OfflineRecognizer = class {
  createStream() {
    return { acceptWaveform({ samples }) { this.seconds = Math.round(samples.length / 16000); } };
  }
  decode() {}
  getResult(stream) {
    try {
      return { text: fs.readFileSync(${JSON.stringify(join(dir, "said.txt"))}, "utf8") };
    } catch {
      return { text: "heard " + stream.seconds + "s" };
    }
  }
};
`,
  );
  return dir;
}
