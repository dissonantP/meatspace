// Copied from herdr's packages/web/src/chat-input.ts.

/** Images pasted with no text, renamed so each upload gets its own file name. */
export function pastedImages(data: DataTransfer | null): File[] {
  if (data === null || data.getData("text/plain") !== "") return [];
  return Array.from(data.files)
    .filter((f) => f.type.startsWith("image/"))
    .map((f, i) => {
      const ext = /^image\/([a-z0-9]+)/iu.exec(f.type)?.[1]?.toLowerCase().replace("jpeg", "jpg") ?? "png";
      return new File([f], `pasted-${String(Date.now())}-${String(i)}.${ext}`, { type: f.type });
    });
}
