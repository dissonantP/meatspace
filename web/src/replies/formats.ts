import type { ReplyFormat } from "@meatspace/shared";

export const FORMATS: { value: ReplyFormat; label: string }[] = [
  { value: "text", label: "Plain text" },
  { value: "markdown", label: "Markdown" },
  { value: "html", label: "HTML" },
  { value: "openui", label: "OpenUI" },
];
