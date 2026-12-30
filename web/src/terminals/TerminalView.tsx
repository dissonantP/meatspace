import { useEffect, useRef, useState } from "react";
import { openAddress, openOutside } from "../route";
import { KeysBar } from "./KeysBar";
import { encodeMobileTerminalChord, mobileTerminalPrintableKey } from "./terminal/mobileTerminalControls";
import { type ConnectionState, connectTerminal, type TerminalConnection } from "./terminal/terminalConnection";
import { DEFAULT_TERMINAL_FONT_SIZE_PX } from "./terminal/terminalPrefs";
import { GhosttyRenderer } from "./terminal/terminalRenderer";
import { readTerminalTheme } from "./terminal/terminalTheme";
import { attachZoomGestures, clampZoom, loadZoom, saveZoom, TERMINAL_ZOOM_KEY } from "./zoom";

// Copied from herdr's packages/web/src/TerminalView.tsx (minus its image upload, which is for
// Claude panes). A live terminal: the borrowed ghostty-web renderer drawing the bytes the server
// streams from the TerminalBackend, typing and the keys bar going back the same way.
// Remounted per terminal (`key={id}` in the caller), so one view is one attach.

const LABELS: Record<ConnectionState, string> = {
  connecting: "Connecting…",
  live: "Live",
  reconnecting: "Reconnecting…",
  ended: "Session ended",
  failed: "Couldn't open the terminal: it can't be reached. Close it and open a new one.",
};

export interface TerminalViewProps {
  readonly paneId: string;
  /** A linked Meatspace's terminal: what it prints is that side's word, so its links open nothing of this App. */
  readonly link?: string | undefined;
  /** The socket dropped (not the terminal ending): maybe the login is gone. */
  readonly onDrop?: () => void;
  /** The terminal itself ended, e.g. the program it ran exited. */
  readonly onEnded?: () => void;
}

export function TerminalView({ paneId, link, onDrop, onEnded }: TerminalViewProps) {
  const host = useRef<HTMLDivElement>(null);
  const connection = useRef<TerminalConnection | null>(null);
  const ctrlRef = useRef(false);
  const [ctrl, setCtrl] = useState(false);
  const [state, setState] = useState<ConnectionState>("connecting");
  const [screen, setScreen] = useState("");
  const [failure, setFailure] = useState("");
  const [zoom, setZoom] = useState(() => loadZoom(TERMINAL_ZOOM_KEY));
  const zoomRef = useRef(zoom);
  const onDropRef = useRef(onDrop);
  onDropRef.current = onDrop;
  const onEndedRef = useRef(onEnded);
  onEndedRef.current = onEnded;

  const rendererRef = useRef<GhosttyRenderer | null>(null);
  const [notice, setNotice] = useState("");
  const noticeTimer = useRef(0);
  const flash = (text: string) => {
    setNotice(text);
    window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(""), 1500);
  };

  // The Paste key: read the clipboard (needs the browser's permission; https only) and paste it like Ctrl+V.
  // If the browser refuses (or the user denies the permission), ask for the text instead so paste still works.
  const paste = async () => {
    let text = "";
    try {
      text = await navigator.clipboard.readText();
    } catch {
      text = window.prompt("Paste text to send to the terminal") ?? "";
    }
    if (text !== "") rendererRef.current?.paste(text);
    rendererRef.current?.focusTextInput();
  };

  const arm = (armed: boolean) => {
    ctrlRef.current = armed;
    setCtrl(armed);
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: one attach per terminal; the helpers it uses only touch refs and state setters
  useEffect(() => {
    const element = host.current;
    if (element === null) return;
    const renderer = new GhosttyRenderer(
      DEFAULT_TERMINAL_FONT_SIZE_PX * zoomRef.current,
      undefined,
      readTerminalTheme(element),
    );
    const open = link === undefined ? openAddress : openOutside;
    renderer.openLink = open;
    rendererRef.current = renderer;
    let disposed = false;
    let stopInput = () => {};
    let observer: ResizeObserver | null = null;

    const sendSize = () => {
      const size = renderer.fit();
      connection.current?.sendResize(size.cols, size.rows);
    };

    // Pinch or Ctrl+wheel over the terminal changes only its font size (task 080); the refit tells the core the new size.
    const applyZoom = (z: number) => {
      const next = clampZoom(z);
      if (next === zoomRef.current) return;
      zoomRef.current = next;
      setZoom(next);
      saveZoom(next, TERMINAL_ZOOM_KEY);
      renderer.setFontSize(DEFAULT_TERMINAL_FONT_SIZE_PX * next);
      sendSize();
    };
    const stopZoom = attachZoomGestures(element, () => zoomRef.current, applyZoom);

    void renderer
      .mount(element)
      .then(() => {
        if (disposed) return;
        renderer.setAccessibleScreenListener(setScreen);
        renderer.setTapFocusHandler(() => "terminal");
        renderer.setMobileTouchSelection(
          "copy",
          (event) => {
            if (event.type === "selection")
              void navigator.clipboard?.writeText(event.text).then(
                () => flash("Copied"),
                () => undefined,
              );
            else open(event.url);
          },
          1500,
        );
        stopInput = renderer.onInput((data) => {
          // Sticky Ctrl from the keys bar turns the next typed character into its control character.
          if (ctrlRef.current && Array.from(data).length === 1) {
            arm(false);
            connection.current?.sendInput(encodeMobileTerminalChord(mobileTerminalPrintableKey(data), ["ctrl"]));
            return;
          }
          connection.current?.sendInput(data);
        });
        const handlers: Parameters<typeof connectTerminal>[1] = {
          onOutput: (bytes) => renderer.write(bytes),
          // Every attach starts with a full paint of the screen: reset first so a reconnect doesn't double it.
          onFreshStart: () => renderer.write("\x1bc"),
          onState: (s) => {
            setState(s);
            if (s === "ended") onEndedRef.current?.();
          },
          onOpen: sendSize,
          onDrop: () => onDropRef.current?.(),
        };
        connection.current = connectTerminal(paneId, handlers, link);
        observer = new ResizeObserver(sendSize);
        observer.observe(element);
        if (window.matchMedia("(pointer: fine)").matches) renderer.focus();
      })
      // The renderer failing to start (e.g. its wasm didn't load) must not leave "Connecting…" up forever.
      .catch((e) => {
        if (disposed) return;
        setFailure(e instanceof Error ? e.message : String(e));
        setState("failed");
      });

    return () => {
      disposed = true;
      stopZoom();
      observer?.disconnect();
      stopInput();
      connection.current?.close();
      connection.current = null;
      rendererRef.current = null;
      window.clearTimeout(noticeTimer.current);
      renderer.dispose();
    };
  }, [paneId, link]);

  return (
    <div className="terminal-view" data-testid="terminal-view" data-state={state} data-zoom={zoom}>
      <div className="terminal-state" data-testid="terminal-state" data-state={state}>
        {LABELS[state]}
        {failure && `: ${failure}`}
      </div>
      {notice !== "" && (
        <div className="terminal-notice" role="status" data-testid="terminal-notice">
          {notice}
        </div>
      )}
      <div ref={host} className="terminal-host" data-testid="terminal" />
      {/* The screen as text: what a screen reader reads, and what tests assert on. */}
      <pre className="sr-only" data-testid="terminal-text" aria-live="off">
        {screen}
      </pre>
      <KeysBar
        ctrl={ctrl}
        onCtrl={arm}
        onPaste={() => void paste()}
        onSend={(text) => connection.current?.sendInput(text)}
      />
    </div>
  );
}
