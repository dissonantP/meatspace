// Hands conversation mode the microphone's samples as they're recorded, a quarter of a second at a
// time, so speech can be recognized while you're still talking. Any message back asks for the rest.
const BATCH = sampleRate / 4;

class Tap extends AudioWorkletProcessor {
  constructor() {
    super();
    this.batch = new Int16Array(BATCH);
    this.length = 0;
    this.port.onmessage = () => {
      this.send();
      this.port.postMessage(null);
    };
  }

  process([input]) {
    for (const s of input?.[0] ?? []) {
      this.batch[this.length++] = Math.max(-1, Math.min(1, s)) * 32767;
      if (this.length === BATCH) this.send();
    }
    return true;
  }

  send() {
    if (this.length) this.port.postMessage(this.batch.slice(0, this.length));
    this.length = 0;
  }
}

registerProcessor("tap", Tap);
