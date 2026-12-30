/** One server-sent event: its data, and its id if it has one. */
export type Event = { data: string; id?: string };

/** The most one event may be; a stream with a longer one is ended. */
const MOST = 16 * 1024 * 1024;
/** How often a quiet stream says something, so nothing on the way takes it for dead. */
const BEAT_MS = 25_000;

const written = ({ data, id }: Event) => `data: ${data}\n${id === undefined ? "" : `id: ${id}\n`}\n`;

function read(block: string): Event | undefined {
  const data: string[] = [];
  let id: string | undefined;
  for (const line of block.split("\n")) {
    if (line.startsWith("data:")) data.push(line.slice(line.startsWith("data: ") ? 6 : 5));
    else if (line.startsWith("id:")) id = line.slice(3).trim();
  }
  return data.length ? { data: data.join("\n"), ...(id !== undefined && { id }) } : undefined;
}

/**
 * The stream of events `source`, each as `change` has it, without those it drops. It ends when `source` does, when
 * `stop` fires, or on an event that's too long.
 */
export function changedEvents(
  source: ReadableStream<Uint8Array>,
  change: (event: Event) => Event | undefined,
  stop?: AbortSignal,
  ended: () => void = () => undefined,
): Response {
  const reader = source.getReader();
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let held = "";
  let beat: NodeJS.Timeout | undefined;
  let done = false;
  const end = () => {
    done = true;
    clearInterval(beat);
    ended();
    void reader.cancel().catch(() => undefined);
  };
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const close = () => {
        if (done) return;
        end();
        controller.close();
      };
      stop?.addEventListener("abort", close, { once: true });
      // A comment, which a browser skips.
      beat = setInterval(() => controller.enqueue(encoder.encode(":\n\n")), BEAT_MS);
      beat.unref();
      const pump = async () => {
        for (;;) {
          const { value, done: over } = await reader.read();
          if (over || done) return close();
          held += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
          if (held.length > MOST) return close();
          const blocks = held.split("\n\n");
          held = blocks.pop() ?? "";
          for (const block of blocks) {
            const event = read(block);
            const said = event && change(event);
            if (said && !done) controller.enqueue(encoder.encode(written(said)));
          }
        }
      };
      pump().catch(close);
    },
    cancel: end,
  });
  return new Response(body, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } });
}
