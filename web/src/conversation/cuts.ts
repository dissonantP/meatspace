/** Where speech being recorded can be cut into pieces, each recognized on its own. */

const RATE = 16_000;
const FRAME = RATE * 0.03;

export type Cutting = {
  /** No piece is shorter than this, in seconds: a short one has less context to be recognized by. */
  min: number;
  /** How long a quiet has to be to count as a pause, in seconds. */
  pause: number;
  /** A piece this long is cut at its quietest spot, pause or not, as the server cuts long speech. */
  max: number;
};

/** How loud each frame of `samples` is. */
function levels(samples: Int16Array): number[] {
  return Array.from({ length: Math.floor(samples.length / FRAME) }, (_, f) => {
    let sum = 0;
    for (let i = f * FRAME; i < (f + 1) * FRAME; i++) sum += (samples[i] as number) ** 2;
    return Math.sqrt(sum / FRAME);
  });
}

/** The length of the first finished piece of `samples`, if there is one yet. */
export function cutAt(samples: Int16Array, { min, pause, max }: Cutting): number | undefined {
  if (samples.length < min * RATE) return undefined;
  const level = levels(samples);
  const sorted = [...level].sort((a, b) => a - b);
  // Quiet is judged by this recording's own noise and voice.
  const noise = sorted[Math.floor(sorted.length * 0.05)] as number;
  const voice = sorted[Math.floor(sorted.length * 0.95)] as number;
  const quiet = noise + (voice - noise) * 0.1;
  const frames = Math.ceil((pause * RATE) / FRAME);
  let run = 0;
  for (let f = 0; f < level.length; f++) {
    run = (level[f] as number) < quiet ? run + 1 : 0;
    // In the middle of the pause, so neither side loses the edge of a word.
    const middle = Math.round((f + 1 - run / 2) * FRAME);
    if (run >= frames && middle >= min * RATE) return middle <= max * RATE ? middle : quietest(level, max);
  }
  return samples.length >= max * RATE ? quietest(level, max) : undefined;
}

/** The quietest frame in the last five seconds before `max`. */
function quietest(level: number[], max: number): number {
  const end = Math.floor((max * RATE) / FRAME);
  let best = end - 1;
  for (let f = Math.max(0, end - Math.ceil((5 * RATE) / FRAME)); f < end; f++)
    if ((level[f] as number) < (level[best] as number)) best = f;
  return Math.round((best + 0.5) * FRAME);
}
