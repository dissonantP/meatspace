import type { AgentSession } from "@meatspace/shared";
import { formatTokens, isHigh, percent } from "../shell/numbers";
import "./context-meter.css";

/**
 * How full the agent's context window is: a small percentage by the composer chips, with the tokens
 * used out of the window as a plain title tooltip. Nothing clickable, so it can't be hit by accident
 * next to the send button. Nothing shows until the agent has reported it.
 */
export function ContextMeter({ context }: { context: AgentSession["context"] }) {
  if (!context || context.size <= 0) return null;
  const share = { percent: (context.used / context.size) * 100 };
  return (
    <span className="ms-context" data-high={isHigh(share) || undefined}>
      <span
        className="ms-context-percent"
        title={`Context window: ${formatTokens(context.used)} of ${formatTokens(context.size)} tokens used`}
      >
        {percent(share.percent)}
      </span>
    </span>
  );
}
