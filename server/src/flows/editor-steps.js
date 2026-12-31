// Runs inside the workflow editor's frame, after ./editor-bridge.js. A frame as narrow as a phone's
// can't show the diagram readably, so it gets the steps as a list: tapping one opens its properties,
// and Diagram is the editor's own canvas, for connecting, moving and deleting.
(() => {
  const NARROW = 600;
  const KINDS = {
    start: "Start",
    end: "End",
    prompt: "Prompt",
    subAgent: "Sub-agent",
    askUserQuestion: "Ask user question",
    ifElse: "If/Else",
    switch: "Switch",
    branch: "Branch",
  };
  // What the editor writes in title case or with an emoji, as the App would say it.
  const SAID = {
    "Node Palette": "Node palette",
    "Basic Nodes": "Basic nodes",
    "Control Flow": "Control flow",
    "Sub-Agent": "Sub-agent",
    "Ask User Question": "Ask user question",
    "Node Name": "Node name",
    "Evaluation Target": "Evaluation target",
    "Edit in Editor": "Edit in editor",
    "Browse Sub-Agent": "Browse sub-agents",
    "Select Sub-Agent": "Select a sub-agent",
    "+ Create New": "+ Create new",
    "Add to Workflow": "Add to workflow",
    "Multiple Selection": "Multiple selection",
    "AI Suggests Options": "AI suggests options",
    "+ Add Option": "+ Add option",
    "💡 Quick Start": "Quick start",
  };
  const rewrite = () => {
    const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = texts.nextNode(); node; node = texts.nextNode()) {
      const said = SAID[node.nodeValue];
      // Not the user's own names: of a step's, only its kind, which is said beside an icon.
      const parent = node.parentElement;
      const theirs = parent.closest(".react-flow__node") && !parent.closest(".react-flow__node :has(> svg)");
      if (said && !theirs && !parent.closest(".ms-steps, textarea")) node.nodeValue = said;
    }
  };

  const element = (tag, props, ...children) => {
    const made = Object.assign(document.createElement(tag), props);
    made.append(...children);
    return made;
  };
  const press = (selector) => document.querySelector(selector)?.closest("button")?.click();

  const title = (node) => node.data.label || node.data.description || node.id;
  /** The steps in the order they're reached from Start, then those nothing leads to. */
  const inOrder = (nodes, edges) => {
    const steps = new Map(nodes.filter((n) => n.type !== "group").map((n) => [n.id, n]));
    const reached = [...steps.values()].filter((n) => n.type === "start").map((n) => n.id);
    for (let i = 0; i < reached.length; i++)
      for (const { source, target } of edges)
        if (source === reached[i] && steps.has(target) && !reached.includes(target)) reached.push(target);
    const loose = [...steps.keys()].filter((id) => !reached.includes(id));
    // End reads last, however early a branch gets to it.
    const last = (id) => (steps.get(id).type === "end" ? 1 : 0);
    return {
      steps: [...reached, ...loose].sort((a, b) => last(a) - last(b)).map((id) => steps.get(id)),
      loose: new Set(loose),
    };
  };
  /** Where a step leads, in words, when that isn't simply the step below it. */
  const leads = (node, below, nodes, edges) => {
    const out = edges.filter((e) => e.source === node.id);
    if (node.type === "end") return [];
    if (!out.length) return ["Not connected to a next step"];
    const choices = node.data.branches ?? node.data.options;
    if (out.length === 1 && !choices && out[0].target === below?.id) return [];
    return out.map((e) => {
      const to = nodes.find((n) => n.id === e.target);
      const choice = choices?.[Number(/\d+$/.exec(e.sourceHandle ?? "")?.[0])]?.label;
      const name = to?.type === "end" ? "End" : to && title(to);
      return `${choice ? `${choice}: then` : "Then"} ${name}`;
    });
  };

  const open = (id) => document.querySelector(`.react-flow__node[data-id="${CSS.escape(id)}"]`)?.click();
  const item = (node, more) =>
    element(
      "li",
      {},
      element(
        "button",
        { type: "button", onclick: () => open(node.id) },
        element("span", { className: "ms-step-more", textContent: KINDS[node.type] ?? node.type }),
        ...(node.type === "start" || node.type === "end" ? [] : [element("span", { textContent: title(node) })]),
        ...more.map((textContent) => element("span", { className: "ms-step-more", textContent })),
      ),
    );

  let view = "steps";
  let shown;
  const list = element("div", { className: "ms-steps" });
  list.setAttribute("role", "region");
  list.setAttribute("aria-label", "Steps");
  const choose = (next) => {
    view = next;
    render();
    if (next === "diagram") setTimeout(() => press(".react-flow__controls-fitview"), 100);
  };
  const tab = (name, label) =>
    element("button", { type: "button", textContent: label, onclick: () => choose(name), value: name });
  // The palette is where steps are added: it opens full width, and folds once one is picked.
  const add = element("button", {
    type: "button",
    className: "ms-steps-add",
    textContent: "Add step",
    onclick: () => {
      picking = window.meatspaceDrawn()?.nodes.length;
      press("button svg.lucide-panel-left-open");
    },
  });
  const bar = element("div", { className: "ms-steps-switch" }, tab("steps", "Steps"), tab("diagram", "Diagram"), add);
  // How many steps there were when the palette was opened from here, to tell when one is picked.
  let picking;

  const render = () => {
    const canvas = document.querySelector(".react-flow");
    const drawn = window.meatspaceDrawn();
    if (!canvas || !drawn || window.innerWidth >= NARROW) {
      bar.remove();
      list.remove();
      return;
    }
    // Only once it's there: a pick's own dialog, of roles say, is part of the palette.
    if (drawn.nodes.length > picking) {
      picking = undefined;
      press("button svg.lucide-panel-left-close");
    }
    const toolbar = document.querySelector('[data-tour="toolbar-actions"]');
    if (toolbar && toolbar.nextSibling !== bar) toolbar.after(bar);
    for (const button of bar.querySelectorAll("button[value]"))
      button.setAttribute("aria-pressed", String(button.value === view));
    add.hidden = view !== "steps";
    if (view !== "steps") return list.remove();
    if (list.parentElement !== canvas.parentElement) canvas.parentElement.append(list);
    const { steps, loose } = inOrder(drawn.nodes, drawn.edges);
    const rows = steps.map((node, i) => {
      const text = node.data.prompt || node.data.questionText;
      return [
        node,
        [
          ...(text && text !== title(node) ? [text.length > 160 ? `${text.slice(0, 160)}…` : text] : []),
          ...(loose.has(node.id) ? ["Nothing leads here"] : []),
          ...leads(node, steps[i + 1], drawn.nodes, drawn.edges),
        ],
      ];
    });
    const next = JSON.stringify(rows.map(([node, more]) => [node.id, node.type, title(node), more]));
    if (next === shown) return;
    shown = next;
    list.replaceChildren(element("ol", {}, ...rows.map(([node, more]) => item(node, more))));
  };

  setInterval(() => {
    render();
    rewrite();
  }, 300);
})();
