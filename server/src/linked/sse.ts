/** One server-sent event: its data, and its id if it has one. */
export type Event = { data: string; id?: string };

/** The most one event may be; a stream with a longer one is ended. */
const MOST = 16 * 1024 * 1024;
/** How often a quiet stream says something, so nothing on the way takes it for dead. */
const BEAT_MS = 25_000;

const written = ({ data, id }: Event) => `data: ${data}\n${id === undefined ? "" : `id: ${id}\n`}\n`;

function readEvent(block: string): Event | undefined {
  const data: string[] = [];
  let id: string | undefined;
  for (const line of block.split("\n")) {
    if (line.startsWith("data:")) data.push(line.slice(line.startsWith("data: ") ? 6 : 5));
    else if (line.startsWith("id:")) id = line.slice(3).trim();
  }
  return data.length ? { data: data.join("\n"), ...(id !== undefined && { id }) } : undefined;
}

/** The events that come from `reader`, until its stream ends; fails on one that's too long. */
async function* events(reader: ReadableStreamDefaultReader<Uint8Array>): AsyncGenerator<Event> {
  const decoder = new TextDecoder();
  let held = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    held += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
    if (held.length > MOST) throw new Error("an event is too long");
    const blocks = held.split("\n\n");
    held = blocks.pop() ?? "";
    for (const block of blocks) {
      const event = readEvent(block);
      if (event) yield event;
    }
  }
}

/**
 * The stream of events `source`, each as `change` has it, without those it drops. It ends when `source` does, when
 * `stop` fires, on an event that's too long, or with `backlog`, once that many bytes wait to be read.
 */
export function changedEvents(
  source: ReadableStream<Uint8Array>,
  change: (event: Event) => Event | undefined,
  stop?: AbortSignal,
  ended: () => void = () => undefined,
  backlog?: number,
): Response {
  const reader = source.getReader();
  const encoder = new TextEncoder();
  let beat: NodeJS.Timeout | undefined;
  let done = false;
  const end = () => {
    done = true;
    clearInterval(beat);
    ended();
    void reader.cancel().catch(() => undefined);
  };
  const body = new ReadableStream<Uint8Array>(
    {
      start(controller) {
        const close = () => {
          if (done) return;
          end();
          controller.close();
        };
        // One that has fired already says nothing more.
        if (stop?.aborted) return close();
        stop?.addEventListener("abort", close, { once: true });
        // A comment, which a browser skips.
        beat = setInterval(() => controller.enqueue(encoder.encode(":\n\n")), BEAT_MS);
        beat.unref();
        const pump = async () => {
          for await (const event of events(reader)) {
            if (done) break;
            const said = change(event);
            if (said) controller.enqueue(encoder.encode(written(said)));
            if (backlog !== undefined && (controller.desiredSize ?? 0) <= 0) break;
          }
          close();
        };
        pump().catch(close);
      },
      cancel: end,
    },
    backlog === undefined ? undefined : new ByteLengthQueuingStrategy({ highWaterMark: backlog }),
  );
  return new Response(body, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } });
}

/** The data of each event of `source`, until it ends; fails on one that's too long. */
export async function* eventData(source: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = source.getReader();
  try {
    for await (const { data } of events(reader)) yield data;
  } finally {
    void reader.cancel().catch(() => undefined);
  }
}
