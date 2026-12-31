import { type AgentSession, AgentSessionList, type CreateSessionRequest, HostList } from "@meatspace/shared";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { api, errorText, postJson } from "../../api";
import { isMeatspaceHost, meatspaceHost } from "../../meatspaceHost";
import { Chat } from "./Chat";

/** The agent sessions, a form to start one in a folder, and the chat of the selected one. */
export function AgentSessions() {
  const [sessions, setSessions] = useState<AgentSession[]>([]);
  const [selected, setSelected] = useState<string>();
  const [cwd, setCwd] = useState("");
  /** A role id to start the session from, or empty for none. */
  const [role, setRole] = useState("");
  const [hosts, setHosts] = useState<string[]>([meatspaceHost()]);
  const [host, setHost] = useState(meatspaceHost);
  const [error, setError] = useState<string>();

  const refresh = useCallback(() => {
    api("/api/agents/sessions")
      .then((res) => res.json())
      .then((body) => setSessions(AgentSessionList.parse(body)))
      .catch((e) => setError(errorText(e)));
  }, []);
  useEffect(refresh, [refresh]);
  useEffect(() => {
    api("/api/agents/hosts")
      .then((res) => res.json())
      .then((body) => setHosts(HostList.parse(body)))
      .catch((e) => setError(errorText(e)));
  }, []);

  async function create(e: FormEvent) {
    e.preventDefault();
    setError(undefined);
    try {
      const res = await postJson("/api/agents/sessions", {
        cwd,
        ...(role ? { role } : {}),
        ...(!isMeatspaceHost(host) ? { host } : {}),
      } satisfies CreateSessionRequest);
      const session: AgentSession = await res.json();
      setSelected(session.id);
      refresh();
    } catch (err) {
      setError(errorText(err));
    }
  }

  return (
    <section>
      <h2>Agent sessions</h2>
      <form onSubmit={create}>
        <input
          aria-label="Folder"
          placeholder="/path/to/project"
          size={50}
          value={cwd}
          onChange={(e) => setCwd(e.target.value)}
        />
        <input
          aria-label="Role"
          placeholder="role id (optional)"
          value={role}
          onChange={(e) => setRole(e.target.value)}
        />
        {hosts.length > 1 && (
          <select aria-label="Machine" value={host} onChange={(e) => setHost(e.target.value)}>
            {hosts.map((h) => (
              <option key={h}>{h}</option>
            ))}
          </select>
        )}
        <button type="submit" disabled={!cwd}>
          New session in folder
        </button>
        <button type="button" onClick={refresh}>
          Refresh
        </button>
      </form>
      {error && <p role="alert">{error}</p>}
      <ul>
        {sessions.map((s) => (
          <li key={s.id}>
            <button type="button" aria-pressed={s.id === selected} onClick={() => setSelected(s.id)}>
              {s.title}
            </button>{" "}
            {s.state} · {s.host && <>on {s.host} · </>}
            {s.cwd} · <code>{s.id}</code>
            {s.role && (
              <>
                {" "}
                · role <code>{s.role.id}</code> at <code>{s.role.version}</code>
              </>
            )}
          </li>
        ))}
      </ul>
      {selected && <Chat key={selected} id={selected} />}
    </section>
  );
}
