import { AgentSession, HOME_SPACE_ID, type MoveSpaceRequest, SpaceTree } from "@meatspace/shared";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { api, errorText, patchJson, postJson } from "../../api";
import { Chat } from "../agents/Chat";
import { Inbox } from "../agents/Inbox";
import { TitleForm } from "./TitleForm";

type Entry = { node: SpaceTree; parentId: string | null; index: number; siblings: number; depth: number };

/** Every space in tree order, with where it sits. */
function flatten(nodes: SpaceTree[], parentId: string | null = null, depth = 0): Entry[] {
  return nodes.flatMap((node) => {
    // Those at the root are listed with Home's children; they have no parent and are ordered among themselves.
    const siblings = nodes.filter((n) => n.root === node.root);
    const index = siblings.indexOf(node);
    return [
      { node, parentId: node.root ? null : parentId, index, siblings: siblings.length, depth },
      ...flatten(node.children, node.id, depth + 1),
    ];
  });
}

function Tree({ nodes, selected, pick }: { nodes: SpaceTree[]; selected?: string; pick: (id: string) => void }) {
  return (
    <ul>
      {nodes.map((n) => (
        <li key={n.id}>
          <button type="button" aria-current={selected === n.id || undefined} onClick={() => pick(n.id)}>
            {n.name} · {n.state}
            {n.newUpdates && " · new updates"}
          </button>
          {n.children.length ? <Tree nodes={n.children} selected={selected} pick={pick} /> : null}
        </li>
      ))}
    </ul>
  );
}

/** Spaces: the tree from Home down with each space's state, and the selected space with its settings and agent. */
export function Spaces() {
  const [home, setHome] = useState<SpaceTree>();
  const [selected, setSelected] = useState<string>();
  const [error, setError] = useState<string>();

  const refresh = useCallback(async () => {
    try {
      setHome(SpaceTree.parse(await (await api("/api/spaces")).json()));
    } catch (e) {
      setError(errorText(e));
    }
  }, []);
  useEffect(() => void refresh(), [refresh]);

  /** Runs a change, then reloads the tree; true if it worked. */
  const run = async (action: () => Promise<unknown>) => {
    setError(undefined);
    let ok = true;
    try {
      await action();
    } catch (e) {
      setError(errorText(e));
      ok = false;
    }
    await refresh();
    return ok;
  };

  const entries = home ? flatten([home]) : [];
  const entry = entries.find((e) => e.node.id === selected);
  const space = entry?.node;
  const parentId = entry?.parentId ?? null;
  /** Its own subtree, which it can't move into. */
  const below = new Set(space ? flatten([space]).map((e) => e.node.id) : []);

  const create = (name: string) =>
    run(async () => {
      const res = await postJson("/api/spaces", { name, ...(space && { parentId: space.id }) });
      setSelected((await res.json()).id);
    });
  const move = (body: MoveSpaceRequest) => space && run(() => postJson(`/api/spaces/${space.id}/move`, body));
  const rename = (name: string) => run(async () => space && (await patchJson(`/api/spaces/${space.id}`, { name })));
  const remove = () => {
    if (!space || (space.children.length && !confirm(`Delete "${space.name}" and everything under it?`))) return;
    void run(async () => {
      await api(`/api/spaces/${space.id}`, { method: "DELETE" });
      setSelected(undefined);
    });
  };

  return (
    <section>
      <h2>Spaces</h2>
      {error && <p role="alert">{error}</p>}
      <div className="debug-split">
        <nav className="debug-tree" aria-label="Spaces">
          <TitleForm label={space ? `New space under ${space.name}` : "New space"} submit={create} />
          <button type="button" onClick={() => void refresh()}>
            Refresh
          </button>
          {home && <Tree nodes={[home]} selected={selected} pick={setSelected} />}
        </nav>
        <div>
          {space && entry ? (
            <>
              <h3>{space.name}</h3>
              <p className="spaces-id">{space.id}</p>
              <p>
                State: {space.state}
                {space.crash && (
                  <>
                    {" "}
                    · crashed {space.crash.at}, exit {space.crash.exitCode ?? space.crash.signal ?? "unknown"}
                  </>
                )}
                {space.newUpdates && " · new updates"}
              </p>
              {space.id !== HOME_SPACE_ID && (
                <>
                  <TitleForm label="Rename" initial={space.name} submit={rename} />
                  <p>
                    <button
                      type="button"
                      disabled={entry.index === 0}
                      onClick={() => move({ parentId, index: entry.index - 1 })}
                    >
                      Up
                    </button>{" "}
                    <button
                      type="button"
                      disabled={entry.index === entry.siblings - 1}
                      onClick={() => move({ parentId, index: entry.index + 1 })}
                    >
                      Down
                    </button>{" "}
                    <label>
                      Move under{" "}
                      <select value={parentId ?? ""} onChange={(e) => move({ parentId: e.target.value })}>
                        {entries
                          .filter((e) => !below.has(e.node.id))
                          .map((e) => (
                            <option key={e.node.id} value={e.node.id}>
                              {"  ".repeat(e.depth)}
                              {e.node.name}
                            </option>
                          ))}
                      </select>
                    </label>
                  </p>
                  <button type="button" onClick={remove}>
                    Delete
                  </button>
                </>
              )}
              <h4>Settings</h4>
              <pre>{JSON.stringify(space.settings, null, 2)}</pre>
              <SpaceAgent key={space.id} id={space.id} />
            </>
          ) : (
            <p>Select a space.</p>
          )}
        </div>
      </div>
    </section>
  );
}

/**
 * A space's agent: its session, a prompt to the space (which starts the agent if it has none, and
 * waits in its inbox while it works), cancel, restart, and its chat.
 */
function SpaceAgent({ id }: { id: string }) {
  const [agent, setAgent] = useState<AgentSession | null>();
  const [text, setText] = useState("");
  const [error, setError] = useState<string>();
  const base = `/api/spaces/${id}/agent`;

  const refresh = useCallback(async () => {
    try {
      setAgent(AgentSession.nullable().parse(await (await api(base)).json()));
    } catch (e) {
      setError(errorText(e));
    }
  }, [base]);
  useEffect(() => void refresh(), [refresh]);

  const run = async (action: () => Promise<unknown>) => {
    setError(undefined);
    try {
      await action();
    } catch (e) {
      setError(errorText(e));
    }
    await refresh();
  };
  const prompt = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await postJson(`${base}/prompt`, { text });
      setText("");
    });
  };

  return (
    <div>
      <h4>
        Agent{" "}
        <button type="button" onClick={() => void refresh()}>
          Refresh
        </button>
      </h4>
      {error && <p role="alert">{error}</p>}
      {agent ? (
        <p>
          {agent.id} · {agent.state} · {agent.cwd}
          {agent.role && <> · role {agent.role.id}</>}{" "}
          <button type="button" onClick={() => void run(() => postJson(`${base}/cancel`, {}))}>
            Cancel
          </button>{" "}
          <button type="button" onClick={() => void run(() => postJson(`${base}/restart`, {}))}>
            Restart
          </button>
        </p>
      ) : (
        agent === null && <p>No agent yet.</p>
      )}
      <form onSubmit={prompt}>
        <label>
          Prompt the space <input value={text} size={40} onChange={(e) => setText(e.target.value)} />
        </label>{" "}
        <button type="submit" disabled={!text}>
          Send
        </button>
      </form>
      {agent && (
        <>
          <Inbox key={`inbox-${agent.id}`} id={agent.id} />
          <Chat key={agent.id} id={agent.id} />
        </>
      )}
    </div>
  );
}
