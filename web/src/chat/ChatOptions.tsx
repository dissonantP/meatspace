import { type ToggleEvent, useId, useRef, useState } from "react";
import { useAnchored } from "../ui/anchor";
import { Switch } from "../ui/Field";
import { IconButton } from "../ui/Icon";
import { Row } from "../ui/Row";
import { useCollapseToolCalls } from "./ToolGroup";
import { useShowTimestamps } from "./timestamps";
import "./chat-options.css";

/** The chat's view options as switch rows, as the Options popover shows them. */
export function ChatOptionRows() {
  const [collapse, setCollapse] = useCollapseToolCalls();
  const [stamps, setStamps] = useShowTimestamps();
  return (
    <>
      <Switch label="Collapse tool calls" checked={collapse} onChange={setCollapse} />
      <Switch label="Show timestamps" checked={stamps} onChange={setStamps} />
    </>
  );
}

/** One button for the chat's view options and adding to its task list (which shows nothing while empty), which open in a popover (a bottom sheet on a phone). */
export function ChatOptions({ onAddTask }: { onAddTask: () => void }) {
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
        <Row
          onOpen={() => {
            card.current?.hidePopover();
            onAddTask();
          }}
        >
          Add to task list
        </Row>
        <ChatOptionRows />
      </div>
    </>
  );
}
