/** How a saved attachment is written into a message: a link to the file the agent reads, on a line of its own. */
export const linkTo = (path: string) => `[${path.split("/").at(-1)}](<${path}>)`;

/** An attached file's name that's an image's. */
export const IMAGE = /\.(png|jpe?g|gif|webp|avif|svg|heic)$/i;

const LINK = /^\[([^\]\n]+)\]\(<([^>\n]+)>\)$/;

/** A sent message's text, and the attachments linked on the lines at its end (see `linkTo`). */
export function attachmentsOf(message: string) {
  const lines = message.split("\n");
  const files: { name: string; path: string }[] = [];
  for (let m = LINK.exec(lines.at(-1) ?? ""); m; m = LINK.exec(lines.at(-1) ?? "")) {
    files.unshift({ name: m[1] as string, path: m[2] as string });
    lines.pop();
  }
  return { text: lines.join("\n").trimEnd(), files };
}

/** The message as sent: what was typed, then a line linking each attachment. */
export const withAttachments = (text: string, paths: string[]) =>
  [text.trim(), paths.map(linkTo).join("\n")].filter(Boolean).join("\n\n");

/** A file's bytes as base64. */
export function base64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ""));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}
