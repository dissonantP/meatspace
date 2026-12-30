import type { acp, PermissionItem } from "@meatspace/shared";
import { useState } from "react";
import { spaceAgentApi } from "../agentApi";
import { errorText } from "../api";
import { Icon } from "../ui/Icon";
import { ErrorState } from "../ui/StatePatterns";
import { MeatspaceCallView, useSayCall } from "./MeatspaceCallView";
import { meatspaceCall } from "./meatspaceCall";
import { type ToolCallItem, ToolLabel, type ToolMark, ToolOutput, toolIcon } from "./ToolRow";
import "./permission-card.css";

/** What each kind of option is called on the card, and how the answered row is marked. */
const KINDS: Record<acp.PermissionOptionKind, { label: string; mark: ToolMark }> = {
  allow_once: { label: "Allow", mark: { text: "allowed" } },
  allow_always: { label: "Always allow", mark: { text: "always allowed" } },
  reject_once: { label: "Deny", mark: { text: "denied", bad: true } },
  reject_always: { label: "Always deny", mark: { text: "always denied", bad: true } },
};

/** What the agent says of a call it asks to run: the tool's `description` (Claude's Bash sends one), and a reason it was flagged, if the request carries one. */
export function contextOf({ toolCall }: PermissionItem): { description?: string; reason?: string } {
  const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
  const input = toolCall.rawInput as Record<string, unknown> | null | undefined;
  const meta = toolCall._meta as Record<string, unknown> | null | undefined;
  return {
    // Meatspace's own tools take a `description` as something to save, not as word of what the call is for.
    description: meatspaceCall(toolCall) ? undefined : text(input?.description),
    reason: text(meta?.reason) ?? text(meta?.decisionReason) ?? text(meta?.blockedPath),
  };
}

/** How long ago, roughly: "just now", "5 min ago", "3 h ago", "2 d ago". */
export function agoOf(since: string, now = Date.now()): string {
  const min = Math.max(0, Math.floor((now - Date.parse(since)) / 60_000));
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  if (min < 48 * 60) return `${Math.floor(min / 60)} h ago`;
  return `${Math.floor(min / 1440)} d ago`;
}

/** Whether the request still waits on an answer. */
export const isOpen = (permission: PermissionItem) => !permission.outcome && !permission.lost;

/** How an answered request's tool row is marked: the answer, or cancelled if it never got one. */
export function markOf(permission: PermissionItem): ToolMark {
  const { outcome } = permission;
  const chosen =
    outcome?.outcome === "selected" ? permission.options.find((o) => o.optionId === outcome.optionId) : undefined;
  return chosen ? KINDS[chosen.kind].mark : { text: "cancelled" };
}

/**
 * A permission request: the tool call and what it will do, with an answer button per option. Allow is the
 * one filled button. Options that would share a label go by their own names.
 */
export function PermissionCard({
  spaceId,
  permission,
  tool,
  asked,
}: {
  spaceId: string;
  permission: PermissionItem;
  tool: ToolCallItem;
  /** Who asked and since when, when the card is away from that agent's own chat. */
  asked?: { by: string; since: string };
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const allow = permission.options.find((o) => o.kind === "allow_once");
  const content = permission.toolCall.content ?? tool.toolCall.content ?? [];
  const label = (o: acp.PermissionOption) =>
    permission.options.filter((p) => KINDS[p.kind].label === KINDS[o.kind].label).length > 1
      ? o.name
      : KINDS[o.kind].label;

  const answer = async (optionId: string) => {
    setBusy(true);
    setError(undefined);
    try {
      await spaceAgentApi(spaceId).answerPermission(permission.requestId, optionId);
    } catch (e) {
      // On success the card stays busy until the answer comes back on the stream and it collapses.
      setError(errorText(e));
      setBusy(false);
    }
  };

  const { description, reason } = contextOf(permission);
  const sayCall = useSayCall();
  const call = meatspaceCall(permission.toolCall, permission.addressee);
  const raw = (
    <>
      {call ? (
        <MeatspaceCallView call={call} />
      ) : (
        <div className="ms-perm-head">
          <Icon name={toolIcon(tool)} />
          <span className="ms-perm-what">
            <ToolLabel item={tool} />
          </span>
        </div>
      )}
      {content.length > 0 && (
        <div className="ms-perm-out">
          <ToolOutput content={content} />
        </div>
      )}
    </>
  );

  return (
    <section
      className="ms-perm"
      aria-label={`Permission: ${call ? sayCall(call) : (description ?? tool.toolCall.title)}`}
    >
      {asked && (
        <p className="ms-perm-asked">
          {asked.by} asked {agoOf(asked.since)}
        </p>
      )}
      {description && <p className="ms-perm-why">{description}</p>}
      {reason && <p className="ms-perm-reason">Flagged: {reason}</p>}
      {description ? (
        <details className="ms-perm-raw">
          <summary>Show what it will run</summary>
          {raw}
        </details>
      ) : (
        raw
      )}
      <div className="ms-perm-actions">
        {permission.options.map((o) => (
          <button
            key={o.optionId}
            type="button"
            title={o.name}
            className={o === allow ? "primary" : o.kind.startsWith("reject") ? "ghost" : undefined}
            disabled={busy}
            onClick={() => void answer(o.optionId)}
          >
            {label(o)}
          </button>
        ))}
      </div>
      {error && <ErrorState message={error} />}
    </section>
  );
}
