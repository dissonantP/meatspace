import { useEffect, useMemo, useRef, useState } from "react";
import { goBack, guardLeave } from "../route";
import { ConfirmDelete } from "../ui/ConfirmDelete";
import { IconButton } from "../ui/Icon";
import { editorHost } from "./host";
import { editorTheme } from "./theme";
import "./flows.css";

/** A workflow in the graphical editor, which runs sandboxed in a frame and saves through its host. */
export function FlowEditor({ id }: { id: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const host = useMemo(() => editorHost(id), [id]);

  // Whether the editor holds changes it hasn't saved, as its bridge says.
  const [dirty, setDirty] = useState(false);
  const [leaving, setLeaving] = useState<{ proceed: () => void }>();
  const release = useRef<() => void>(undefined);
  useEffect(() => {
    if (!dirty) return;
    release.current = guardLeave((proceed) => setLeaving({ proceed }));
    const unload = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", unload);
    return () => {
      release.current?.();
      window.removeEventListener("beforeunload", unload);
    };
  }, [dirty]);

  // The frame loads once; after a second load it has gone to some other page, which gets no answers.
  const loads = useRef(0);

  useEffect(() => {
    loads.current = 0;
    const onMessage = async ({ source, data }: MessageEvent) => {
      const editor = frame.current;
      // Only the frame's own messages: its origin is opaque, so the source is what identifies it.
      if (!editor?.contentWindow || source !== editor.contentWindow || loads.current > 1) return;
      if (data.type === "MEATSPACE_DIRTY") return setDirty(data.dirty === true);
      const replies = await host(data);
      if (data.type === "WEBVIEW_READY") replies.unshift(editorTheme(editor));
      for (const reply of replies) editor.contentWindow?.postMessage(reply, "*");
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [host]);

  return (
    <div className="ms-flow">
      <div className="ms-flow-head">
        <IconButton
          name="back"
          label="Back"
          className="ghost"
          onClick={() => goBack({ view: "admin", section: "workflows" })}
        />
        <h1>Workflows</h1>
      </div>
      <iframe
        key={id}
        ref={frame}
        title="Workflow editor"
        src="/flow-editor/"
        sandbox="allow-scripts"
        onLoad={() => loads.current++}
      />
      {leaving && (
        <ConfirmDelete
          name="changes"
          verb="Discard"
          action="Discard changes"
          what="This workflow has changes that aren't saved."
          onDelete={async () => {
            release.current?.();
            leaving.proceed();
          }}
          onClose={() => setLeaving(undefined)}
        />
      )}
    </div>
  );
}
