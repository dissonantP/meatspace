import type { RootContent } from "hast";
import bash from "highlight.js/lib/languages/bash";
import css from "highlight.js/lib/languages/css";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import markdown from "highlight.js/lib/languages/markdown";
import python from "highlight.js/lib/languages/python";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";
import { createLowlight } from "lowlight";

// Syntax highlighting for the code editor: which language a file is in, by its name, and where its
// tokens are, from highlight.js's grammars (through lowlight). HTML's grammar (xml) highlights the CSS and
// JavaScript inside it too.

const lowlight = createLowlight({ bash, css, javascript, json, markdown, python, typescript, xml, yaml });

const BY_EXTENSION: Record<string, string> = {
  html: "xml",
  htm: "xml",
  xml: "xml",
  svg: "xml",
  css: "css",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "javascript",
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  tsx: "typescript",
  json: "json",
  jsonc: "json",
  yaml: "yaml",
  yml: "yaml",
  md: "markdown",
  markdown: "markdown",
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  py: "python",
};

/** The language of the file `path`, by its extension (a dotfile like `.bashrc` by its whole name); none for plain text. */
export function languageOf(path: string): string | undefined {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  if (/^\.(bash|zsh)(rc|_profile)$|^\.profile$/.test(name)) return "bash";
  const dot = name.lastIndexOf(".");
  return dot > 0 ? BY_EXTENSION[name.slice(dot + 1)] : undefined;
}

/** A highlighted stretch of the text: from `from` to `to`, its highlight.js classes (e.g. `hljs-keyword`). */
export type Token = { from: number; to: number; className: string };

/** Where `text`'s tokens are in `language`. */
export function tokens(text: string, language: string): Token[] {
  const found: Token[] = [];
  let at = 0;
  const walk = (nodes: RootContent[], classes: string[]) => {
    for (const node of nodes) {
      if (node.type === "text") {
        const to = at + node.value.length;
        if (classes.length) found.push({ from: at, to, className: classes.join(" ") });
        at = to;
      } else if (node.type === "element") {
        const own = node.properties.className;
        // Only highlight.js's own classes: an embedded language's wrapper (`css`) isn't one.
        const marks = Array.isArray(own) ? own.map(String).filter((c) => c.startsWith("hljs-")) : [];
        walk(node.children, [...classes, ...marks]);
      }
    }
  };
  walk(lowlight.highlight(language, text).children, []);
  return found;
}
