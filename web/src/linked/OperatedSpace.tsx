import { SpaceTree } from "@meatspace/shared";
import { useEffect, useState } from "react";
import { errorText } from "../api";
import { Chat } from "../chat/Chat";
import type { Route } from "../route";
import { MachineChip } from "../spaces/MachineMark";
import { type Space, spacesFrom } from "../spaces/spaces";
import { ForeignText } from "../ui/Markdown";
import { StateIndicator } from "../ui/State";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { usePolled } from "../usePolled";
import { linkedId, linkedParts } from "./address";
import { LinkedSpaceView } from "./LinkedSpaceView";
import { dismissLinked, sendLinked, useLinkedChat } from "./linked";
import { type Pending, PendingSent } from "./PendingSent";
import "../space/space.css";
import "../spaces/machine.css";

/** How often its spaces are read again, as this Meatspace's own are. */
const POLL_MS = 3000;

const parse = (body: unknown) => spacesFrom(SpaceTree.parse(body));

/** A space there, and whether its agent CLI waits for a login, which is done on that machine. */
type Operated = Space & { loggedOut?: true };

/**
 * The other one's space as the chat takes one: under both ids, and without what only works on its own machine (its
 * folder's path here would mean another folder, and its CLI is logged in there).
 */
function operated(link: string, { folder: _, loginRequired, parent, children, ...space }: Space): Operated {
  return {
    ...space,
    ...(loginRequired && { loggedOut: true }),
    id: linkedId(link, space.id),
    ...(parent && { parent: linkedId(link, parent) }),
    children: children.map((child) => linkedId(link, child)),
  };
}

/** What was sent from here that isn't there yet, or never got there: the chat only shows what has. */
function useUnsent(link: string, space: string) {
  const { value: chat, refresh } = useLinkedChat(link, space);
  const [failed, setFailed] = useState<string>();
  const act = (done: Promise<unknown>) => {
    setFailed(undefined);
    done.then(() => refresh()).catch((e) => setFailed(errorText(e)));
  };
  const dismiss = (p: Pending) => act(dismissLinked(link, p.id));
  // The failed one goes only once the new one is kept, so the text can't be lost.
  const retry = (p: Pending) => act(sendLinked(link, space, p.text).then(() => dismissLinked(link, p.id)));
  const unsent = chat?.pending.filter((p) => p.state === "waiting" || p.state === "failed") ?? [];
  // The chat shows one as soon as it gets there: asked often meanwhile, so it isn't shown here as well.
  const waiting = unsent.some((p) => p.state === "waiting");
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => void refresh(), 500);
    return () => clearInterval(timer);
  }, [waiting, refresh]);
  const shown = (
    <>
      {unsent.map((p) => (
        <PendingSent key={p.id} message={p} onRetry={() => retry(p)} onDismiss={() => dismiss(p)} />
      ))}
      {failed && <ErrorState message={failed} onDismiss={() => setFailed(undefined)} />}
    </>
  );
  return { reachable: chat?.reachable, shown };
}

/** A space of a linked Meatspace that lets this one's user operate it: its chat, as one of this one's own. */
export function OperatedSpace({ link, name: on, space: id }: { link: string; name: string; space: string }) {
  const { value, error, refresh } = usePolled(`/api/linked/${encodeURIComponent(link)}/api/spaces`, parse, POLL_MS);
  const spaces = value?.map((s) => operated(link, s));
  const space = spaces?.find((s) => s.id === linkedId(link, id));
  const unsent = useUnsent(link, id);
  // Its controls would do nothing: what was last read, and a box that keeps what's written.
  if (unsent.reachable === false || (!value && error)) return <LinkedSpaceView link={link} name={on} space={id} />;
  if (!space)
    return (
      <section className="ms-space">
        {error || value ? (
          <ErrorState message={error ?? `this space isn't there any more on ${on}`} />
        ) : (
          <LoadingState />
        )}
      </section>
    );
  // Named by either id, as what's said there names its own.
  const spaceOf = (named: string) => spaces?.find((s) => s.id === named || linkedParts(s.id)?.space === named);
  const routeTo = (named: string): Route => ({ view: "linked", link, space: linkedParts(named)?.space ?? named });
  return (
    <section className="ms-space" aria-label={space.name}>
      <header className="ms-space-head ms-linked-head">
        <div className="ms-space-titlebar">
          <span className="ms-icon">
            <StateIndicator state={space.state} dot />
          </span>
          <div className="ms-space-heading">
            <h1 className="ms-space-title">
              <span className="ms-space-name">{space.name}</span>
            </h1>
            <MachineChip space={{ host: on }} />
          </div>
        </div>
      </header>
      {error && <ErrorState message={error} />}
      {space.loggedOut && <ErrorState message={`Its agent CLI is logged out: log in on ${on}`} />}
      <ForeignText value>
        <Chat
          space={space}
          onChange={async () => void (await refresh())}
          spaceOf={spaceOf}
          routeTo={routeTo}
          tail={unsent.shown}
        />
      </ForeignText>
    </section>
  );
}
