import { useEffect, useMemo, useRef, useState } from "react";
import { goBack, guardLeave } from "../route";
import { ConfirmDelete } from "../ui/ConfirmDelete";
import { IconButton } from "../ui/Icon";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { editorHost } from "./host";
import { editorTheme } from "./theme";
import "./flows.css";

/** How long the editor has to show the workflow before the page offers to load it again. */
const START_MS = 30_000;

/**
 * The editor's sandboxed frame, which saves through its host. Covered by the loading state until it
 * has the workflow, and by an error with Retry if that doesn't happen.
 */
function EditorFrame({ id, onDirty, onRetry }: { id: string; onDirty: (dirty: boolean) => void; onRetry: () => void }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const host = useMemo(() => editorHost(id), [id]);
  const [up, setUp] = useState(false);
  const [failed, setFailed] = useState<string>();

  // The frame loads once; after a second load it has gone to some other page, which gets no answers.
  const loads = useRef(0);

  useEffect(() => {
    if (up || failed) return;
    const late = setTimeout(() => setFailed("The editor didn’t start."), START_MS);
    return () => clearTimeout(late);
  }, [up, failed]);

  useEffect(() => {
    loads.current = 0;
    const onMessage = async ({ source, data }: MessageEvent) => {
      const editor = frame.current;
      // Only the frame's own messages: its origin is opaque, so the source is what identifies it.
      if (!editor?.contentWindow || source !== editor.contentWindow || loads.current > 1) return;
      if (data.type === "MEATSPACE_DIRTY") return onDirty(data.dirty === true);
      const replies = await host(data);
      if (data.type === "WEBVIEW_READY") replies.unshift(editorTheme(editor));
      for (const reply of replies) editor.contentWindow?.postMessage(reply, "*");
      // The answer to this is the workflow, or why there isn't one.
      if (data.type !== "EDITOR_MOUNTED") return;
      const error = replies.find((r) => r.type === "ERROR");
      if (error) setFailed((error.payload as { message: string }).message);
      else setUp(true);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [host, onDirty]);

  return (
    <div className="ms-flow-body">
      <iframe
        ref={frame}
        title="Workflow editor"
        src="/flow-editor/"
        sandbox="allow-scripts"
        onLoad={() => loads.current++}
      />
      {!up && (
        <div className="ms-flow-cover">
          {failed ? <ErrorState message={failed} onRetry={onRetry} /> : <LoadingState />}
        </div>
      )}
    </div>
  );
}

/** A workflow in the graphical editor. */
export function FlowEditor({ id }: { id: string }) {
  const [attempt, setAttempt] = useState(0);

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
      <EditorFrame key={`${id}:${attempt}`} id={id} onDirty={setDirty} onRetry={() => setAttempt((n) => n + 1)} />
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
