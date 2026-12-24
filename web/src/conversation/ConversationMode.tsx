import type { AgentSession } from "@meatspace/shared";
import { useEffect, useMemo, useRef, useState } from "react";
import { spaceAgentApi } from "../agentApi";
import type { SessionView } from "../sessionStream";
import type { Space } from "../spaces/spaces";
import { Glyph, IconButton } from "../ui/Icon";
import type { IconName } from "../ui/icons";
import type { Seen, View } from "./controller";
import { newsOf } from "./news";
import { speakable } from "./speakable";
import { useConversation } from "./useConversation";
import "./conversation.css";

type Props = {
  space: Space;
  session?: AgentSession;
  items: SessionView["items"];
  /** The newest item the chat had when the mode opened. */
  mark: string;
  /** Messages that wait for the agent. */
  queued: number;
  /** The agent crashed or is restarting. */
  down: boolean;
  /** Subspaces waiting on you, which are only said, not answered, here. */
  blocked: Space[];
  onSent: () => void;
  onClose: () => void;
};

/**
 * Conversation mode, over the whole screen: you talk and tap when done, the agent's replies are read
 * out, and the microphone opens again once it's finished. One big button does whatever comes next;
 * Back or Close leaves.
 */
export function ConversationMode({ space, session, items, mark, queued, down, blocked, onSent, onClose }: Props) {
  const seen = useSeen({ space, session, items, mark, queued, down, blocked });
  const { view, lost, conversation } = useConversation(space.id, seen, async (text) => {
    await spaceAgentApi(space.id).prompt(text);
    onSent();
  });
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => dialog.current?.showModal(), []);
  const stop = useStopAgent(space.id, (text) => conversation.current?.notice(text));
  const working = (seen.busy && !view?.asking) || seen.background;
  const label = view ? labelOf(view, lost) : { state: "", hint: "" };

  return (
    <dialog ref={dialog} className="ms-talk" aria-label={`Conversation with ${space.name}`} onClose={onClose}>
      <header className="ms-talk-head">
        <span className="ms-talk-name">{space.name}</span>
        <IconButton name="x" label="Leave conversation mode" className="ghost" onClick={onClose} />
      </header>
      <button
        type="button"
        className="ms-talk-main"
        data-phase={view?.phase ?? "waiting"}
        data-lost={lost || undefined}
        onClick={() => conversation.current?.tap()}
      >
        <Glyph name={view ? glyphOf(view, lost) : "mic"} />
        <span className="ms-talk-state" role="status">
          <span className="ms-talk-now">{label.state}</span>
          <span>{label.hint}</span>
        </span>
        <span className="ms-talk-words">{view && wordsOf(view)}</span>
      </button>
      <footer className="ms-talk-actions">
        <button
          type="button"
          disabled={!view || (view.phase === "waiting" && view.paused)}
          onClick={() => conversation.current?.cancel()}
        >
          {view?.phase === "speaking" ? "Stop reading" : "Discard"}
        </button>
        <button
          type="button"
          disabled={!view?.replied || (view.phase !== "waiting" && view.phase !== "speaking")}
          onClick={() => conversation.current?.repeat()}
        >
          Repeat
        </button>
        <button type="button" className="danger ms-talk-stop" disabled={!working} onClick={stop.tap}>
          {stop.armed ? "Tap again to stop" : "Stop agent"}
        </button>
      </footer>
    </dialog>
  );
}

/** How long the second tap on Stop agent is waited for. */
const ARMED_MS = 4000;

/** Stopping the agent's turn, on a second tap: one by mistake would lose its work. */
function useStopAgent(spaceId: string, say: (text: string) => void) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const off = setTimeout(() => setArmed(false), ARMED_MS);
    return () => clearTimeout(off);
  }, [armed]);
  const tap = () => {
    setArmed(!armed);
    if (!armed) return say("Tap again to stop the agent.");
    spaceAgentApi(spaceId)
      .cancel()
      .then(
        () => say("Agent stopped."),
        () => say("I couldn't stop the agent."),
      );
  };
  return { armed, tap };
}

/** The question you're answering, what's being read, or what you last sent. */
function wordsOf({ phase, ask, saying, heard }: View): string | undefined {
  if (phase === "speaking") return saying;
  if (ask) return ask;
  return phase !== "listening" && heard ? `Last sent: ${heard}` : undefined;
}

function glyphOf({ phase, held, busy, background, asking }: View, lost: boolean): IconName {
  if (phase === "speaking") return "stop";
  if (phase === "failed" || phase === "interrupted" || held || lost) return "alert";
  if (phase === "transcribing" || (phase === "waiting" && (background || (busy && !asking)))) return "clock";
  return "mic";
}

/** What the big button says: what's happening, and what a tap does. */
export function labelOf(view: View, lost: boolean): { state: string; hint: string } {
  const { phase, paused, held, problem, busy, background, asking } = view;
  const as = (state: string, hint = "") => ({ state, hint });
  switch (phase) {
    case "speaking":
      return as("Reading", "Tap to skip and talk");
    case "starting":
      return as("Wait", "Opening the microphone");
    case "listening":
      return as("Listening", asking ? "Answer, then tap" : "Tap when done");
    case "interrupted":
      return as("Interrupted", "Tap to go on talking");
    case "transcribing":
      return as("Sending");
    case "failed":
      return as("Failed", problem);
    default:
      if (lost) return as("No connection");
      if (problem) return as("No microphone", problem);
      if (held) return as("Stopped", "Tap to go on reading");
      if (busy && !asking) return as("Working", "Tap to talk");
      if (background) return as("Background work", "Tap to talk");
      return paused ? as("Ready", "Tap to talk") : as("One moment");
  }
}

/** The chat as conversation mode needs it. */
function useSeen({ space, session, items, mark, queued, down, blocked }: Omit<Props, "onSent" | "onClose">): Seen {
  const news = useMemo(() => newsOf(items, session, mark), [items, session, mark]);
  const { loginRequired, offlineHost } = space;
  const troubles = [
    down && { id: `down ${space.crash?.at}`, text: "The agent has crashed. Restart it in the chat." },
    session?.error && !down && { id: `error ${session.error}`, text: `Error. ${speakable(session.error)}` },
    loginRequired && { id: "login", text: "The agent needs you to log in again, in the chat." },
    offlineHost && { id: `offline ${offlineHost}`, text: `${offlineHost} is offline. Messages will wait.` },
    ...blocked.map((s) => ({ id: `blocked ${s.id}`, text: `${s.name} is waiting for you, in its own chat.` })),
  ].filter((t) => !!t);
  return {
    busy:
      session?.state === "running" ||
      !!session?.ownTurn ||
      queued > 0 ||
      (space.state === "working" && session?.state !== "idle"),
    background: !!session?.background,
    turn: session?.lastPromptAt,
    request: session?.waiting?.request,
    stuck: down || !!loginRequired || !!offlineHost,
    news,
    troubles,
  };
}
