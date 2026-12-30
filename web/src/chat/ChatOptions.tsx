import { type ToggleEvent, useId, useRef, useState } from "react";
import { useAnchored } from "../ui/anchor";
import { Switch } from "../ui/Field";
import { IconButton } from "../ui/Icon";
import { useCollapseAgentCalls } from "./AgentTurn";
import { useCollapseToolCalls } from "./ToolGroup";
import { useShowTimestamps } from "./timestamps";
import "./chat-options.css";

/** The chat's view options as switch rows, as the Options popover shows them. */
export function ChatOptionRows() {
  const [collapse, setCollapse] = useCollapseToolCalls();
  const [agents, setAgents] = useCollapseAgentCalls();
  const [stamps, setStamps] = useShowTimestamps();
  return (
    <>
      <Switch label="Collapse tool calls" checked={collapse} onChange={setCollapse} />
      <Switch label="Collapse agent-to-agent calls" checked={agents} onChange={setAgents} />
      <Switch label="Show timestamps" checked={stamps} onChange={setStamps} />
    </>
  );
}

/** One button for the chat's view options, which open in a popover (a bottom sheet on a phone). */
export function ChatOptions() {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  useAnchored(open, card, button);
  return (
    <>
      <IconButton
        ref={button}
        name="sliders"
        label="Chat options"
        className="ghost ms-chat-options-button"
        popoverTarget={id}
        aria-expanded={open}
      />
      <div
        ref={card}
        id={id}
        popover="auto"
        role="dialog"
        aria-label="Chat options"
        className="ms-popover ms-chat-options"
        onToggle={(e: ToggleEvent<HTMLDivElement>) => setOpen(e.newState === "open")}
      >
        <div className="ms-options-title">Chat options</div>
        <ChatOptionRows />
      </div>
    </>
  );
}
