const RATE = 16_000;

/** A recording under way. */
export type Recording = {
  /** Ends it, as 16 kHz mono 16-bit speech. */
  stop: () => Promise<Int16Array>;
};

/** Whether the page's Permissions-Policy header (the server's, or a proxy's) or its frame shuts a feature off. */
export function blocked(feature: "microphone" | "screen-wake-lock"): boolean {
  type Policy = { allowsFeature: (name: string) => boolean };
  const doc = document as Document & { permissionsPolicy?: Policy; featurePolicy?: Policy };
  return (doc.permissionsPolicy ?? doc.featurePolicy)?.allowsFeature(feature) === false;
}

/** Why the microphone can't be used, in words to read out. */
export function microphoneProblem(e: unknown): string {
  if (blocked("microphone")) return "The microphone is blocked by this page's server, not by you.";
  if (e instanceof DOMException && e.name === "NotAllowedError")
    return "The microphone was denied. Allow it in your browser's settings for this site.";
  return "I can't use the microphone.";
}

/**
 * Records the microphone until stopped, however long you pause. `lost` is called if the microphone
 * is taken away meanwhile. It's let go of at once on stop, so a car's Bluetooth goes back to playing.
 */
export async function record(lost: () => void): Promise<Recording> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  const recorder = new MediaRecorder(stream);
  const chunks: Blob[] = [];
  recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  const stopped = new Promise<void>((resolve) => {
    recorder.onstop = () => resolve();
  });
  for (const track of stream.getTracks()) track.onended = lost;
  recorder.start(1000);
  return {
    stop: async () => {
      if (recorder.state !== "inactive") recorder.stop();
      for (const track of stream.getTracks()) track.stop();
      await stopped;
      return chunks.length ? pcmOf(new Blob(chunks, { type: recorder.mimeType })) : new Int16Array();
    },
  };
}

async function pcmOf(blob: Blob): Promise<Int16Array> {
  // Decodes at the context's rate, so this resamples too.
  const context = new OfflineAudioContext(1, 1, RATE);
  const audio = await context.decodeAudioData(await blob.arrayBuffer());
  const samples = audio.getChannelData(0);
  return Int16Array.from(samples, (s) => Math.max(-1, Math.min(1, s)) * 32767);
}

/** A short soft tone: the microphone is open. */
export function chime(context: AudioContext) {
  const tone = context.createOscillator();
  const level = context.createGain();
  tone.frequency.value = 660;
  level.gain.setValueAtTime(0.08, context.currentTime);
  level.gain.exponentialRampToValueAtTime(0.001, context.currentTime + 0.18);
  tone.connect(level).connect(context.destination);
  tone.start();
  tone.stop(context.currentTime + 0.2);
}
