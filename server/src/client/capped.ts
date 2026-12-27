/** A request's body, reading no more than `max` bytes (else undefined): the server may be hacked, and this machine's memory isn't its. */
export async function readCapped(req: Request, max: number): Promise<string | undefined> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of req.body ?? []) {
    size += chunk.length;
    if (size > max) return undefined;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}
