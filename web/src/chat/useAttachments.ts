import { Attachment } from "@meatspace/shared";
import { useRef, useState } from "react";
import { spaceAgentApi } from "../agentApi";
import { errorText } from "../api";
import { base64 } from "./attachments";
import { loadDraftFiles, saveDraftFiles, useKeptDraft } from "./drafts";

/** The server takes up to 40MB of base64, which is 30MB of file. */
const MAX_BYTES = 30 * 1024 * 1024;

/** A file attached to the message being written: saved in the space once `path` is set, uploading until then. */
export type Attached = { key: number; name: string; image: boolean; path?: string };

/**
 * The files attached to the message being written in a space. Each is saved in the space as soon
 * as it's attached; one that fails is dropped, with why in `error`.
 */
export function useAttachments(spaceId: string) {
  const [files, setFiles] = useState<Attached[]>(() => loadDraftFiles<Attached>(spaceId));
  useKeptDraft(files, (fs) => saveDraftFiles(spaceId, fs));
  const [error, setError] = useState<string>();
  // Restored files keep their keys, so new ones count on from them.
  const keys = useRef(Math.max(0, ...files.map((f) => f.key)));

  const upload = async (key: number, file: File, name: string) => {
    try {
      const data = await base64(file);
      const res = await spaceAgentApi(spaceId).attach({ name, data });
      const { path } = Attachment.parse(await res.json());
      setFiles((fs) => fs.map((f) => (f.key === key ? { ...f, path } : f)));
    } catch (e) {
      setFiles((fs) => fs.filter((f) => f.key !== key));
      setError(`Couldn’t attach ${name}: ${errorText(e)}`);
    }
  };

  const attach = (list: Iterable<File>) => {
    setError(undefined);
    for (const file of list) {
      const name = file.name || "file";
      if (file.size > MAX_BYTES) {
        setError(`Couldn’t attach ${name}: it’s over 30MB`);
        continue;
      }
      const key = ++keys.current;
      setFiles((fs) => [...fs, { key, name, image: file.type.startsWith("image/") }]);
      void upload(key, file, name);
    }
  };

  return {
    files,
    error,
    attach,
    clearError: () => setError(undefined),
    remove: (key: number) => setFiles((fs) => fs.filter((f) => f.key !== key)),
    /** Takes these files off once their message is sent; anything attached meanwhile stays. */
    sent: (sent: Attached[]) => setFiles((fs) => fs.filter((f) => !sent.includes(f))),
    uploading: files.some((f) => !f.path),
  };
}

export type Attachments = ReturnType<typeof useAttachments>;
