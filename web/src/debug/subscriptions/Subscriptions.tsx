import {
  type AgentSession,
  AgentSessionList,
  type CreateSubscriptionRequest,
  SpaceTree,
  type Subscription,
  type SubscriptionDelivery,
  SubscriptionList,
  type SubscriptionScope,
} from "@meatspace/shared";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { api, errorText, postJson } from "../../api";

type Draft = {
  watcher: string;
  scopeKind: SubscriptionScope["kind"];
  scopeValue: string;
  mode: SubscriptionDelivery["mode"];
  /** The cron schedule, or the number of turns. */
  amount: string;
};
const empty: Draft = { watcher: "", scopeKind: "space", scopeValue: "", mode: "next_prompt", amount: "" };

/** Every space with its path, Home first. */
const spacePaths = (n: SpaceTree, path: string[] = []): { id: string; path: string }[] => [
  { id: n.id, path: [...path, n.name].join(" / ") },
  ...n.children.flatMap((c) => spacePaths(c, [...path, n.name])),
];

function toRequest(d: Draft): CreateSubscriptionRequest {
  const scope: SubscriptionScope =
    d.scopeKind === "space"
      ? { kind: "space", spaceId: d.scopeValue }
      : d.scopeKind === "role"
        ? { kind: "role", roleId: d.scopeValue }
        : { kind: "session", sessionId: d.scopeValue };
  const delivery: SubscriptionDelivery =
    d.mode === "schedule"
      ? { mode: "schedule", schedule: d.amount }
      : d.mode === "threshold"
        ? { mode: "threshold", turns: Number(d.amount) }
        : { mode: "next_prompt" };
  return { watcher: d.watcher, scope, delivery };
}

const describeScope = (s: SubscriptionScope, title: (id: string) => string, space: (id: string) => string) =>
  s.kind === "space"
    ? `space ${space(s.spaceId)}`
    : s.kind === "role"
      ? `role ${s.roleId}`
      : `session ${title(s.sessionId)}`;
const describeDelivery = (d: SubscriptionDelivery) =>
  d.mode === "next_prompt"
    ? "on its next prompt"
    : d.mode === "schedule"
      ? `on schedule ${d.schedule}`
      : `after ${d.turns} turns`;

/** Subscriptions: who is briefed on what, and when. Built-in ones are space agents' and can't be removed. */
export function Subscriptions() {
  const [subs, setSubs] = useState<Subscription[]>([]);
  const [sessions, setSessions] = useState<AgentSession[]>([]);
  const [spaces, setSpaces] = useState<{ id: string; path: string }[]>([]);
  const [draft, setDraft] = useState<Draft>(empty);
  const [error, setError] = useState<string>();

  const refresh = useCallback(async () => {
    try {
      const [s, a, t] = await Promise.all(
        ["/api/subscriptions", "/api/agents/sessions", "/api/spaces"].map(async (p) => (await api(p)).json()),
      );
      setSubs(SubscriptionList.parse(s));
      setSessions(AgentSessionList.parse(a));
      setSpaces(spacePaths(SpaceTree.parse(t)));
      setError(undefined);
    } catch (e) {
      setError(errorText(e));
    }
  }, []);
  useEffect(() => void refresh(), [refresh]);

  const run = async (action: () => Promise<unknown>) => {
    setError(undefined);
    try {
      await action();
      setDraft(empty);
    } catch (e) {
      setError(errorText(e));
    }
    await refresh();
  };
  const create = (e: FormEvent) => {
    e.preventDefault();
    void run(() => postJson("/api/subscriptions", toRequest(draft)));
  };
  const remove = (id: string) => run(() => api(`/api/subscriptions/${encodeURIComponent(id)}`, { method: "DELETE" }));

  const title = (id: string) => sessions.find((s) => s.id === id)?.title ?? id;
  const space = (id: string) => spaces.find((i) => i.id === id)?.path ?? id;
  const set = (patch: Partial<Draft>) => setDraft({ ...draft, ...patch });
  const sessionOptions = sessions.map((s) => (
    <option key={s.id} value={s.id}>
      {s.title} ({s.id.slice(0, 8)})
    </option>
  ));

  return (
    <section>
      <h2>Subscriptions</h2>
      <button type="button" onClick={() => void refresh()}>
        Refresh
      </button>
      {error && <p role="alert">{error}</p>}
      {subs.length ? (
        <ul>
          {subs.map((s) => (
            <li key={s.id}>
              {title(s.watcher)} hears about {describeScope(s.scope, title, space)}, {describeDelivery(s.delivery)}{" "}
              <code>{s.id}</code>{" "}
              {s.builtIn ? (
                "(manager, built in)"
              ) : (
                <button type="button" onClick={() => void remove(s.id)}>
                  Remove
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p>None.</p>
      )}
      <form onSubmit={create}>
        <h3>New subscription</h3>
        <label>
          Watcher{" "}
          <select value={draft.watcher} onChange={(e) => set({ watcher: e.target.value })}>
            <option value="">pick a session</option>
            {sessionOptions}
          </select>
        </label>{" "}
        <label>
          Scope{" "}
          <select
            value={draft.scopeKind}
            onChange={(e) => set({ scopeKind: e.target.value as Draft["scopeKind"], scopeValue: "" })}
          >
            <option value="space">space</option>
            <option value="role">role</option>
            <option value="session">session</option>
          </select>
        </label>{" "}
        {draft.scopeKind === "role" ? (
          <input aria-label="Role id" value={draft.scopeValue} onChange={(e) => set({ scopeValue: e.target.value })} />
        ) : (
          <select
            aria-label="Scope target"
            value={draft.scopeValue}
            onChange={(e) => set({ scopeValue: e.target.value })}
          >
            <option value="">pick one</option>
            {draft.scopeKind === "space"
              ? spaces.map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.path}
                  </option>
                ))
              : sessionOptions}
          </select>
        )}{" "}
        <label>
          Delivery{" "}
          <select value={draft.mode} onChange={(e) => set({ mode: e.target.value as Draft["mode"] })}>
            <option value="next_prompt">on next prompt</option>
            <option value="schedule">on a cron schedule</option>
            <option value="threshold">after N turns</option>
          </select>
        </label>{" "}
        {draft.mode !== "next_prompt" && (
          <input
            aria-label={draft.mode === "schedule" ? "Schedule" : "N"}
            size={draft.mode === "schedule" ? 14 : 6}
            value={draft.amount}
            onChange={(e) => set({ amount: e.target.value })}
          />
        )}{" "}
        <button type="submit">Add</button>
      </form>
    </section>
  );
}
