import type { FlowSummary } from "@meatspace/shared";
import { type ReactNode, type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Route } from "../route";
import type { Spaces } from "../spaces/spaces";
import { IconButton } from "../ui/Icon";
import { Menu } from "../ui/Menu";
import { EmptyState, ErrorState, LoadingState } from "../ui/StatePatterns";
import { type Asked, UnsavedDialog, useUnsavedGuard } from "../ui/UnsavedChanges";
import { useFlows } from "./api";
import { useFlowActions } from "./FlowActions";
import { appApi, editorHost } from "./host";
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
  gone,
  onDirty,
  onSaved,
  onVersion,
  onRetry,
  onRefused,
  save,
}: {
  id: string;
  /** The workflow has been deleted, so there's nothing to save to. */
  gone: boolean;
  onDirty: (dirty: boolean) => void;
  /** How each save went: why it failed, or nothing. */
  onSaved: (error?: string) => void;
  /** Each version of the workflow the editor has read or written. */
  onVersion: (version: string) => void;
  onRetry: () => void;
  /** The editor wouldn't save when asked to, and says why itself. */
  onRefused: () => void;
  /** Filled with what has the editor save, as its own button does. */
  save: RefObject<(() => void) | undefined>;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const host = useMemo(() => {
    const seen = <T extends { version: string }>(flow: T) => {
      onVersion(flow.version);
      return flow;
    };
    return editorHost(id, {
      ...appApi,
      getFlow: async (flow) => seen(await appApi.getFlow(flow)),
      saveFlow: async (...args) => seen(await appApi.saveFlow(...args)),
    });
  }, [id, onVersion]);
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
    if (up) frame.current?.contentWindow?.postMessage({ type: "MEATSPACE_GONE", gone }, "*");
  }, [up, gone]);

  useEffect(() => {
    save.current = () => frame.current?.contentWindow?.postMessage({ type: "MEATSPACE_SAVE" }, "*");
  }, [save]);

  useEffect(() => {
    loads.current = 0;
    const onMessage = async ({ source, data }: MessageEvent) => {
      const editor = frame.current;
      // Only the frame's own messages: its origin is opaque, so the source is what identifies it.
      if (!editor?.contentWindow || source !== editor.contentWindow || loads.current > 1) return;
      if (data.type === "MEATSPACE_DIRTY") return onDirty(data.dirty === true);
      if (data.type === "MEATSPACE_SAVE_REFUSED") return onRefused();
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
  }, [host, onDirty, onSaved, onRefused]);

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
 * A workflow in the graphical editor, under a title band with its name and menu: Admin's whole view, or
 * a space's Workflows tab. Unsaved changes are asked about before going anywhere that `keeps` says no to.
 */
export function FlowEditor({
  id,
  spaces,
  onBack,
  onOpen,
  keeps,
  hidden,
  onDirty,
  actions,
  spaceId,
  notices,
  closing,
}: {
  id: string;
  spaces: Spaces;
  onBack: () => void;
  /** Opens another workflow here: a copy of this one. */
  onOpen: (id: string) => void;
  keeps?: (to: Route) => boolean;
  /** Kept mounted, out of sight, so it keeps its changes. */
  hidden?: boolean;
  onDirty?: (dirty: boolean) => void;
  /** More for the title band's end. */
  actions?: (flow: FlowSummary) => ReactNode;
  /** The space the editor is in, if it's in one. */
  spaceId?: string;
  /** What those actions have to say, under the title band while the workflow is there. */
  notices?: ReactNode;
  /** What holds this editor wants to close it, and it has unsaved changes. */
  closing?: Asked & { stay: () => void };
}) {
  const [attempt, setAttempt] = useState(0);

  // Whether the editor holds changes it hasn't saved, as its bridge says.
  const [dirty, setDirty] = useState(false);
  const [saveError, setSaveError] = useState<string>();
  const guard = useUnsavedGuard(dirty, keeps);
  const report = useRef(onDirty);
  report.current = onDirty;
  useEffect(() => {
    if (!dirty) return;
    report.current?.(true);
    return () => report.current?.(false);
  }, [dirty]);

  // The question, whoever is asking, and where to go once the save it was answered with goes through.
  const asked = guard.asked ?? closing;
  const save = useRef<() => void>(undefined);
  // The question stays open until the editor answers, which may be out of sight behind it.
  const afterSave = useRef<Asked>(undefined);
  const [savingToLeave, setSavingToLeave] = useState(false);
  const [notSaved, setNotSaved] = useState<string>();
  /** Closes the question, and forgets a save that was to leave. */
  const stay = () => {
    afterSave.current = undefined;
    setSavingToLeave(false);
    setNotSaved(undefined);
    guard.stay();
    closing?.stay();
  };
  const saveAndLeave = () => {
    afterSave.current = asked;
    setSavingToLeave(true);
    setNotSaved(undefined);
    save.current?.();
  };
  const failed = useCallback((why: string) => {
    if (!afterSave.current) return;
    afterSave.current = undefined;
    setSavingToLeave(false);
    setNotSaved(why);
  }, []);
  const left = useRef(stay);
  left.current = stay;
  const onSaved = useCallback(
    (error?: string) => {
      setSaveError(error);
      const to = afterSave.current;
      if (error) return failed(`Not saved: ${error}.`);
      if (!to) return;
      left.current();
      guard.release();
      to.proceed();
    },
    [guard.release, failed],
  );
  const onRefused = useCallback(() => failed("Not saved. Stay, and press Save in the workflow to see why."), [failed]);

  const { list: flows, refresh } = useFlows();
  const flow = flows?.find((f) => f.id === id);
  // Deleted here, in another pane or anywhere else.
  const gone = !!flows && !flow;
  const menu = useFlowActions({
    spaces,
    spaceId,
    onCreated: onOpen,
    onChanged: () => void refresh(),
    onDeleted: onBack,
  });
  const versions = useRef(new Set<string>());
  const onVersion = useCallback((version: string) => void versions.current.add(version), []);
  // What it was last called, to still say which one went.
  const lastName = useRef<string>(undefined);
  if (flow) lastName.current = flow.name;
  // Changed by someone else since the editor read or wrote it.
  const changed = !!flow && versions.current.size > 0 && !versions.current.has(flow.version);

  /** Loads the editor anew, from what's saved. */
  const reload = () => {
    versions.current.clear();
    setDirty(false);
    setSaveError(undefined);
    setAttempt((n) => n + 1);
  };

  // With nothing to lose, a change made elsewhere just shows. Not while hidden: the editor lays itself
  // out from its frame's size.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once for each new version.
  useEffect(() => {
    if (changed && !dirty && !hidden) reload();
  }, [flow?.version, dirty, hidden]);

  // In a space's tab, the space's name is the page's heading.
  const Title = keeps ? "h2" : "h1";
  return (
    <div className="ms-flow" hidden={hidden}>
      <div className="ms-flow-head">
        <IconButton name="back" label="Back" className="ghost" onClick={onBack} />
        <Title>{flow?.name ?? lastName.current ?? "Workflow"}</Title>
        {flow && (
          <div className="ms-flow-actions">
            {/* What's in the menu and the actions takes the saved workflow, so not while there's more to it here. */}
            {/* In the place of what it turns off, so the band keeps its size and the editor stays put. */}
            {dirty && <span className="ms-flow-dirty">Unsaved</span>}
            {!dirty && actions?.(flow)}
            <Menu label="Workflow actions" items={menu.menu(flow)} disabled={dirty} />
          </div>
        )}
      </div>
      {flow && notices}
      {dirty && (gone || changed || saveError) ? (
        <div className="ms-flow-unsaved" role="alert">
          <span>
            {gone
              ? "This workflow was deleted, so these changes can't be saved."
              : saveError
                ? `Not saved: ${saveError}.`
                : "Changed elsewhere since you opened it, so saving is refused."}
          </span>
          {!gone && (
            <button type="button" onClick={reload}>
              Reload and lose my changes
            </button>
          )}
        </div>
      ) : null}
      {gone && !dirty ? (
        <EmptyState
          label="This workflow was deleted."
          action={
            <button type="button" onClick={onBack}>
              Back
            </button>
          }
        />
      ) : (
        <EditorFrame
          key={`${id}:${attempt}`}
          id={id}
          gone={gone}
          onDirty={setDirty}
          onSaved={onSaved}
          onRefused={onRefused}
          save={save}
          onVersion={onVersion}
          onRetry={reload}
        />
      )}
      {!hidden && menu.dialogs}
      {asked &&
        // Out of the editor, which may be hidden.
        createPortal(
          <UnsavedDialog
            what={
              gone
                ? `${lastName.current ?? "This workflow"} was deleted, so your changes can't be saved.`
                : changed
                  ? `${lastName.current ?? "This workflow"} was changed elsewhere since you opened it, so your changes can't be saved.`
                  : `Your changes to ${lastName.current ?? "this workflow"} aren't saved.`
            }
            onSave={gone || changed ? undefined : saveAndLeave}
            saving={savingToLeave}
            error={notSaved}
            onDiscard={() => {
              stay();
              guard.release();
              // Gone now, even if another editor's question then keeps this one on screen.
              reload();
              asked.proceed();
            }}
            onStay={stay}
          />,
          // Still inside the App, whose styles it takes.
          document.querySelector(".ms") ?? document.body,
        )}
    </div>
  );
}
