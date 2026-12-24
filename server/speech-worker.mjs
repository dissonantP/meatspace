// Turns recorded speech into text with the local model in MEATSPACE_SPEECH_DIR (scripts/install-speech.sh),
// in a process of its own so the server never waits on it. Plain JavaScript: sherpa-onnx is loaded from
// that folder, not from this repo, so it's only there for those who installed it.
import { createRequire } from "node:module";
import { join } from "node:path";

const RATE = 16_000;
/** The model's memory grows with the length of audio, so long speech goes in pieces about this long. */
const PIECE = 25 * RATE;
/** How far back from a piece's end a quieter place to cut is looked for. */
const SLACK = 5 * RATE;

const dir = process.env.MEATSPACE_SPEECH_DIR;
const sherpa = createRequire(join(dir, "package.json"))("sherpa-onnx-node");
const model = (file) => join(dir, "model", file);
const recognizer = new sherpa.OfflineRecognizer({
  featConfig: { sampleRate: RATE, featureDim: 80 },
  modelConfig: {
    transducer: {
      encoder: model("encoder.int8.onnx"),
      decoder: model("decoder.int8.onnx"),
      joiner: model("joiner.int8.onnx"),
    },
    tokens: model("tokens.txt"),
    modelType: "nemo_transducer",
    numThreads: 2,
    provider: "cpu",
  },
});

/** Where to end the piece that starts at `from`: the quietest tenth of a second near its full length. */
function cut(samples, from) {
  const end = from + PIECE;
  if (end >= samples.length) return samples.length;
  const step = RATE / 10;
  let best = end;
  let quietest = Number.POSITIVE_INFINITY;
  for (let at = end - SLACK; at + step <= end; at += step) {
    let energy = 0;
    for (let i = at; i < at + step; i++) energy += samples[i] * samples[i];
    if (energy < quietest) {
      quietest = energy;
      best = at + step / 2;
    }
  }
  return best;
}

/** `pcm` is 16 kHz mono, 16-bit. */
function transcribe(pcm) {
  // A copy, since what arrives over IPC can start at an odd byte, which 16-bit samples can't.
  const { buffer } = new Uint8Array(pcm);
  const samples = Float32Array.from(new Int16Array(buffer, 0, buffer.byteLength >> 1), (s) => s / 32768);
  const said = [];
  for (let from = 0; from < samples.length; ) {
    const to = cut(samples, from);
    const stream = recognizer.createStream();
    stream.acceptWaveform({ sampleRate: RATE, samples: samples.slice(from, to) });
    recognizer.decode(stream);
    said.push(recognizer.getResult(stream).text.trim());
    from = to;
  }
  return said.filter(Boolean).join(" ");
}

process.on("message", ({ id, pcm }) => {
  try {
    process.send({ id, text: transcribe(pcm) });
  } catch (e) {
    process.send({ id, error: String(e?.message ?? e) });
  }
});
process.on("disconnect", () => process.exit(0));
process.send({ ready: true });
