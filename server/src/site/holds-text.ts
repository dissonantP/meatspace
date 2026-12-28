import { HOLDS_TEXT, UNTYPED_INPUTS } from "@meatspace/shared";

/**
 * A script for the pages the App frames without being able to look into them (a Site on another machine, the workflow
 * editor): asked by the page around it, it answers whether something typed here would be lost by a reload. Only that
 * yes or no leaves the page. Text rather than a function, whose source a build step could change.
 */
export const HOLDS_TEXT_SCRIPT = `(() => {
  const typed = new Set();
  const UNTYPED = ${JSON.stringify(UNTYPED_INPUTS)};
  addEventListener(
    "input",
    (event) => {
      const field = event.composedPath()[0];
      if (field.isContentEditable || field.tagName === "TEXTAREA" || (field.tagName === "INPUT" && !UNTYPED.includes(field.type)))
        typed.add(field);
    },
    true,
  );
  addEventListener("message", ({ source, data, ports }) => {
    if (source !== parent || data !== ${JSON.stringify(HOLDS_TEXT)}) return;
    for (const field of typed) if (!field.isConnected) typed.delete(field);
    // What's typed in a frame within this page can't be seen from it.
    ports[0]?.postMessage(!!document.querySelector("iframe") || [...typed].some((field) => (field.isContentEditable ? field.textContent : field.value) !== ""));
  });
})();`;
