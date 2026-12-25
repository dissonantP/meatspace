/** What one reader may be behind by; then it's let go, so a slow one doesn't fill the memory. */
const MOST_BEHIND = 8 * 1024 * 1024;

/**
 * What something running here says, as a stream: `listen` calls its argument with what there is now, and then with all
 * that comes, until the function it returns is called. Ends when `ended` does; whoever reads it can leave any time.
 */
export function follow(
  listen: (onData: (chunk: Uint8Array) => void) => () => void,
  ended: Promise<void>,
): ReadableStream<Uint8Array> {
  let leave: () => void = () => undefined;
  let left = false;
  return new ReadableStream<Uint8Array>(
    {
      start(out) {
        leave = listen((chunk) => {
          if (left) return;
          if ((out.desiredSize ?? 0) >= -MOST_BEHIND) return out.enqueue(chunk);
          left = true;
          out.error(new Error("too far behind"));
          leave();
        });
        void ended.then(() => {
          if (!left) out.close();
          left = true;
          leave();
        });
      },
      cancel() {
        left = true;
        leave();
      },
    },
    new ByteLengthQueuingStrategy({ highWaterMark: 0 }),
  );
}
