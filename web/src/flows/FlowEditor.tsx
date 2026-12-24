import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { guardLeave, type Route } from "../route";
import { IconButton } from "../ui/Icon";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { DiscardChanges } from "./DiscardChanges";
import { editorHost } from "./host";
import { editorTheme } from "./theme";
import "./flows.css";

/** How long the editor has to show the workflow before the page offers to load it again. */
const START_MS = 30_000;

/**
 * The editor's sandboxed frame, which saves through its host. Covered by the loading state until it
 * has the workflow, and by an error with Retry if that doesn't happen.
 */
function EditorFrame({
  id,
  onDirty,
  onSaved,
  onRetry,
}: {
  id: string;
  onDirty: (dirty: boolean) => void;
  /** How each save went: why it failed, or nothing. */
  onSaved: (error?: string) => void;
  onRetry: () => void;
}) {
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
      let replies = await host(data);
      if (data.type === "WEBVIEW_READY") replies.unshift(editorTheme(editor));
      const error = replies.find((r) => r.type === "ERROR")?.payload as { message: string } | undefined;
      if (data.type === "SAVE_WORKFLOW") {
        onSaved(error?.message);
        // The page says why it failed; the editor's own popup would call it a validation error.
        if (error) replies = [{ type: "SAVE_CANCELLED", requestId: data.requestId }];
      }
      for (const reply of replies) editor.contentWindow?.postMessage(reply, "*");
      // The answer to this is the workflow, or why there isn't one.
      if (data.type !== "EDITOR_MOUNTED") return;
      if (error) setFailed(error.message);
      else setUp(true);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [host, onDirty, onSaved]);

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

/**
 * A workflow in the graphical editor, under a title band: Admin's whole view, or a space's Workflows
 * tab. Unsaved changes are asked about before going anywhere that `keeps` says no to.
 */
export function FlowEditor({
  id,
  onBack,
  keeps,
  hidden,
  onDirty,
  actions,
}: {
  id: string;
  onBack: () => void;
  keeps?: (to: Route) => boolean;
  /** Kept mounted, out of sight, so it keeps its changes. */
  hidden?: boolean;
  onDirty?: (dirty: boolean) => void;
  /** More for the title band's end. */
  actions?: (dirty: boolean) => ReactNode;
}) {
  const [attempt, setAttempt] = useState(0);

  // Whether the editor holds changes it hasn't saved, as its bridge says.
  const [dirty, setDirty] = useState(false);
  const [saveError, setSaveError] = useState<string>();
  const [leaving, setLeaving] = useState<{ proceed: () => void }>();
  const release = useRef<() => void>(undefined);
  const kept = useRef(keeps);
  kept.current = keeps;
  const report = useRef(onDirty);
  report.current = onDirty;
  useEffect(() => {
    if (!dirty) return;
    report.current?.(true);
    const { current } = kept;
    release.current = guardLeave((proceed) => setLeaving({ proceed }), current && ((to) => !!kept.current?.(to)));
    const unload = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", unload);
    return () => {
      report.current?.(false);
      release.current?.();
      window.removeEventListener("beforeunload", unload);
    };
  }, [dirty]);

  /** Loads the editor anew, from what's saved. */
  const reload = () => {
    setDirty(false);
    setSaveError(undefined);
    setAttempt((n) => n + 1);
  };

  // In a space's tab, the space's name is the page's heading.
  const Title = keeps ? "h2" : "h1";
  return (
    <div className="ms-flow" hidden={hidden}>
      <div className="ms-flow-head">
        <IconButton name="back" label="Back" className="ghost" onClick={onBack} />
        <Title>Workflows</Title>
        {actions && <div className="ms-flow-actions">{actions(dirty)}</div>}
      </div>
      {saveError && (
        <div className="ms-flow-unsaved" role="alert">
          <span>Not saved: {saveError}.</span>
          <button type="button" onClick={reload}>
            Reload and lose my changes
          </button>
        </div>
      )}
      <EditorFrame key={`${id}:${attempt}`} id={id} onDirty={setDirty} onSaved={setSaveError} onRetry={reload} />
      {leaving &&
        // Out of the editor, which may be hidden.
        createPortal(
          <DiscardChanges
            onDiscard={() => {
              setLeaving(undefined);
              release.current?.();
              // Gone now, even if another editor's question then keeps this one on screen.
              reload();
              leaving.proceed();
            }}
            onClose={() => setLeaving(undefined)}
          />,
          // Still inside the App, whose styles it takes.
          document.querySelector(".ms") ?? document.body,
        )}
    </div>
  );
}
