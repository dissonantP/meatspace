import { HOME_SPACE_ID, Terminal } from "@meatspace/shared";
import { type FormEvent, useEffect, useState } from "react";
import { api, errorText, postJson } from "../../api";
import { TerminalView } from "../../terminals/TerminalView";
import { checkLogin, useTerminals } from "../../terminals/terminals";

/** The open terminal lives in the URL hash, so a reload (or a phone reopening the tab) comes back to it. */
const HASH = "#terminal=";
export const openId = () =>
  location.hash.startsWith(HASH) ? decodeURIComponent(location.hash.slice(HASH.length)) : undefined;

/** Shells held outside meatspace, each on a space: the list, starting and ending one, and the open terminal full screen. */
export function Terminals() {
  const { terminals = [], error: listError, refresh } = useTerminals();
  const [open, setOpen] = useState(openId);
  const [spaceId, setSpaceId] = useState<string>(HOME_SPACE_ID);
  const [name, setName] = useState("");
  const [cwd, setCwd] = useState("");
  const [error, setError] = useState<string>();

  useEffect(() => {
    const onHash = () => setOpen(openId());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const show = (id: string | undefined) => {
    if (id) location.hash = HASH + encodeURIComponent(id);
    else history.replaceState(null, "", location.pathname + location.search);
    setOpen(id);
    if (!id) void refresh();
  };

  async function start(e: FormEvent) {
    e.preventDefault();
    setError(undefined);
    try {
      const res = await postJson("/api/terminals", { spaceId, ...(name ? { name } : {}), ...(cwd ? { cwd } : {}) });
      setName("");
      setCwd("");
      show(Terminal.parse(await res.json()).id);
    } catch (e) {
      setError(errorText(e));
    }
  }

  async function kill(id: string) {
    setError(undefined);
    await api(`/api/terminals/${encodeURIComponent(id)}`, { method: "DELETE" }).catch((e) => setError(errorText(e)));
    void refresh();
  }

  if (open)
    return (
      <div className="terminal-screen">
        <div className="terminal-bar">
          <button type="button" onClick={() => show(undefined)}>
            ← Back
          </button>
          <span>{terminals.find((t) => t.id === open)?.name || open}</span>
        </div>
        <TerminalView key={open} paneId={open} onDrop={checkLogin} />
      </div>
    );

  return (
    <section>
      <h2>Terminals</h2>
      {(error ?? listError) && <p role="alert">{error ?? listError}</p>}
      <ul>
        {terminals.map((t) => (
          <li key={t.id}>
            <button type="button" onClick={() => show(t.id)}>
              {t.name || t.id}
            </button>{" "}
            {t.foreground} in {t.cwd} ({t.cols}×{t.rows}) on {t.spaceId}{" "}
            <button type="button" onClick={() => void kill(t.id)}>
              Kill
            </button>
          </li>
        ))}
      </ul>
      <form onSubmit={start}>
        <input aria-label="Space" placeholder="space id" value={spaceId} onChange={(e) => setSpaceId(e.target.value)} />
        <input placeholder="name (optional)" value={name} onChange={(e) => setName(e.target.value)} />
        <input placeholder="folder (default: the space's)" value={cwd} onChange={(e) => setCwd(e.target.value)} />
        <button type="submit">New shell</button>
      </form>
    </section>
  );
}
