// Runs inside the workflow editor's frame, before the editor (CC Workflow Studio's UI, built for
// VS Code). The frame is sandboxed, so this is its whole link to the App: the editor's messages go
// to the page around it (web/src/flows/host.ts), whose replies reach the editor as they are.
(() => {
  // A sandboxed page has no storage, and the editor expects some: kept while the page is.
  for (const name of ["localStorage", "sessionStorage"]) {
    const kept = new Map();
    Object.defineProperty(window, name, {
      value: {
        getItem: (k) => kept.get(k) ?? null,
        setItem: (k, v) => kept.set(k, String(v)),
        removeItem: (k) => kept.delete(k),
        clear: () => kept.clear(),
        key: (i) => [...kept.keys()][i] ?? null,
        get length() {
          return kept.size;
        },
      },
    });
  }

  const send = (message) => window.parent.postMessage(message, "*");

  /** Calls `then` once `selector` is on the page and what it rendered with has had its turn to run. */
  const whenShown = (selector, then) => {
    const look = () => {
      if (!document.querySelector(selector)) return false;
      // The editor starts listening in effects, which run after it renders.
      setTimeout(then, 100);
      return true;
    };
    if (look()) return;
    const watcher = new MutationObserver(() => look() && watcher.disconnect());
    watcher.observe(document.documentElement, { childList: true, subtree: true });
  };

  // The editor doesn't say when it has unsaved changes, so they're found by comparing what its canvas
  // is drawn from (read off React's tree) with what it was when loaded or last saved.
  let saved;
  let saving;
  let dirty = false;
  let sentSave = false;

  const drawn = () => {
    const canvas = document.querySelector(".react-flow");
    const key = canvas && Object.keys(canvas).find((k) => k.startsWith("__reactFiber$"));
    for (let fiber = key && canvas[key]; fiber; fiber = fiber.return) {
      const props = fiber.memoizedProps;
      if (props && Array.isArray(props.nodes) && Array.isArray(props.edges)) return props;
    }
  };
  // For the list of steps (./editor-steps.js).
  window.meatspaceDrawn = drawn;
  const snapshot = () => {
    const canvas = drawn();
    if (!canvas) return undefined;
    const name = document.querySelector('[data-tour="workflow-name-input"]');
    return JSON.stringify([
      name?.value ?? name?.querySelector("input")?.value,
      canvas.nodes.map((n) => [n.id, n.type, n.parentId, Math.round(n.position.x), Math.round(n.position.y), n.data]),
      canvas.edges.map((e) => [e.source, e.sourceHandle, e.target, e.targetHandle]),
    ]);
  };
  const check = () => {
    if (saved === undefined) return;
    const now = snapshot();
    if (now === undefined || (now !== saved) === dirty) return;
    dirty = !dirty;
    send({ type: "MEATSPACE_DIRTY", dirty });
  };
  setInterval(check, 300);
  // An edit made before the editor has settled after loading still counts: what's there when it's
  // first touched is what was saved.
  let loaded = false;
  for (const type of ["pointerdown", "keydown"])
    window.addEventListener(
      type,
      () => {
        if (loaded) saved ??= snapshot();
      },
      true,
    );

  window.acquireVsCodeApi = () => ({
    // Replies that come before the editor listens are lost, so its "ready" waits until it has rendered.
    postMessage: (message) => {
      if (message.type === "SAVE_WORKFLOW") {
        saving = snapshot();
        sentSave = true;
      }
      if (message.type === "WEBVIEW_READY") whenShown("#root > *", () => send(message));
      else send(message);
    },
    getState: () => null,
    setState: () => {},
  });

  // Controls that can't work here: they need VS Code or files on this machine.
  const HIDDEN = ["skill", "mcp", "codex", "branch-session", "subagentflow"].map(
    (s) => `[data-tour="add-${s}-button"]`,
  );
  // A link to a list of agents on GitHub, which the sandbox can't open.
  HIDDEN.push('[role="button"][title*="awesome-claude-code-subagents"]');
  // "Edit in VS Code" beside text fields, which would leave the field locked waiting for it.
  HIDDEN.push('button[title*="VSCode"]');
  // Lighting up the running group and writing a tour need VS Code; and the old kind of branch isn't offered.
  HIDDEN.push(
    '[role="button"][aria-label*="highlight"]',
    '[aria-label="Generate a workflow tour"]',
    '[data-tour="add-end-button"] ~ button',
  );
  const style = document.createElement("style");
  style.textContent = `${HIDDEN.join(",")},[data-meatspace-hidden]{display:none!important}
[data-tour="save-button"]{background:var(--vscode-focusBorder)!important;color:var(--vscode-editor-background)!important}
:disabled[data-tour="save-button"],:disabled [data-tour="save-button"]{opacity:.4!important;cursor:default!important}
.react-flow__controls button{background:var(--vscode-editorWidget-background);border-color:var(--vscode-panel-border);color:var(--vscode-foreground);fill:currentColor}
.react-flow__controls button:hover{background:var(--vscode-list-hoverBackground)}
[role="dialog"] input{min-width:0}
body{margin:0;background:var(--vscode-editor-background);color:var(--vscode-foreground);font-family:var(--vscode-font-family)}`;
  document.documentElement.append(style);

  /** Leaves the toolbar only the workflow's name and Save: hides whatever doesn't hold one of them. */
  const trimToolbar = () => {
    const bar = document.querySelector('[data-tour="toolbar-actions"]');
    const kept = [...(bar?.querySelectorAll('[data-tour="workflow-name-input"], [data-tour="save-button"]') ?? [])];
    if (kept.length < 2) return;
    const walk = (element) => {
      for (const child of element.children) {
        if (kept.includes(child)) continue;
        if (kept.some((k) => child.contains(k))) walk(child);
        else if (!child.hasAttribute("data-meatspace-hidden")) child.setAttribute("data-meatspace-hidden", "");
      }
    };
    walk(bar);
  };
  new MutationObserver(trimToolbar).observe(document.documentElement, { childList: true, subtree: true });

  const click = (selector) => document.querySelector(selector)?.closest("button")?.click();

  window.addEventListener("message", ({ source, data }) => {
    if (source !== window.parent) return;
    if (data.type === "MEATSPACE_THEME") {
      const root = document.documentElement;
      for (const [name, value] of Object.entries(data.vars)) root.style.setProperty(name, value);
      root.style.colorScheme = data.colorScheme;
    }
    if (data.type === "MEATSPACE_GONE") {
      const button = document.querySelector('[data-tour="save-button"]')?.closest("button");
      if (button) button.disabled = data.gone;
    }
    // The App's own Save, on the way out of the page: the editor's button, which may refuse what's drawn.
    if (data.type === "MEATSPACE_SAVE") {
      sentSave = false;
      click('[data-tour="save-button"]');
      setTimeout(() => sentSave || send({ type: "MEATSPACE_SAVE_REFUSED" }), 1000);
    }
    if (data.type === "SAVE_SUCCESS") {
      saved = saving;
      check();
    }
    // The editor mounts its canvas, which takes the workflow, after this.
    if (data.type === "INITIAL_STATE")
      whenShown('[data-tour="toolbar-actions"]', () => send({ type: "EDITOR_MOUNTED" }));
    if (data.type === "LOAD_WORKFLOW") {
      loaded = true;
      setTimeout(() => {
        // On a phone the palette would take most of the screen.
        if (window.innerWidth < 600) click("button svg.lucide-panel-left-close");
        setTimeout(() => click(".react-flow__controls-fitview"), 300);
        // Once it has settled, this is what's saved.
        setTimeout(() => {
          saved ??= snapshot();
        }, 700);
      }, 300);
    }
  });
})();
