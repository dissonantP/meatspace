import type { ChatItem, SpaceInboxEntry, TaskView } from "@meatspace/shared";
import { linkedId } from "@meatspace/shared";
import { useEffect, useId, useRef, useState } from "react";
import { errorText } from "../api";
import { Chat } from "../chat/Chat";
import { ChatBell } from "../chat/ChatBell";
import { ChatOptions } from "../chat/ChatOptions";
import { arrived } from "../chat/pendingMessages";
import { Files } from "../files/Files";
import { FILES_START, type FilesPlace, keepingNav, navigate, type Route } from "../route";
import { OpenFileContext } from "../space/openFile";
import { Terminals } from "../space/Terminals";
import { OfflineChip } from "../spaces/HostOffline";
import { MachineChip } from "../spaces/MachineMark";
import { needsYouItem } from "../spaces/needsYouItem";
import type { Spaces } from "../spaces/spaces";
import { ScheduledNotice } from "../tasks/ScheduledNotice";
import { TasksTable } from "../tasks/TasksTable";
import { BoardButton, BoardDrop } from "../tracker/BoardDrop";
import { Board } from "../tracker/Tracker";
import { ForeignText } from "../ui/Markdown";
import { Menu } from "../ui/Menu";
import { StateIndicator } from "../ui/State";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { useStoredFlag } from "../ui/storedFlag";
import { Tabs, tabId } from "../ui/Tabs";
import { linkedParts } from "./address";
import { LinkedSite } from "./LinkedSite";
import "../site/site.css";
import { LinkedSpaceView } from "./LinkedSpaceView";
import { dismissLinked, sendLinked, useLinkedChat } from "./linked";
import { useOperatedSpaces } from "./operatedSpaces";
import { type Pending, PendingSent } from "./PendingSent";
import { useNeedsYou } from "./useNeedsYou";
import "../space/space.css";
import "../spaces/machine.css";

/** What of a space there can be opened from here. */
const PARTS: { value: "chat" | "tracker" | "files" | "site" | "terminals" | "scheduled"; label: string }[] = [
  { value: "chat", label: "Chat" },
  { value: "tracker", label: "Tasks" },
  { value: "files", label: "Files" },
  { value: "site", label: "Site" },
  { value: "terminals", label: "Terminals" },
  { value: "scheduled", label: "Scheduled" },
];

/** Only for the shape of a message looked for: it's never posted. */
const never = () => Promise.reject<Response>();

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
  // How many items the chat had when each waiting one was first seen: it arrives after them.
  const bases = useRef(new Map<string, number>());
  const there = ({ id, text, state }: Pending, items: ChatItem[], queue: SpaceInboxEntry[]) => {
    if (state !== "waiting" || !items.length) return false;
    const base = bases.current.get(id) ?? items.length;
    bases.current.set(id, base);
    return arrived({ key: 0, status: "sending", post: never, text, base, entryId: id }, items, queue);
  };
  const shown = (items: ChatItem[] = [], queue: SpaceInboxEntry[] = []) => (
    <>
      {unsent
        .filter((p) => !there(p, items, queue))
        .map((p) => (
          <PendingSent key={p.id} message={p} onRetry={() => retry(p)} onDismiss={() => dismiss(p)} />
        ))}
      {failed && <ErrorState message={failed} onDismiss={() => setFailed(undefined)} />}
    </>
  );
  return { reachable: chat?.reachable, shown };
}

/** The space's schedules, as its own Workflows tab lists them. */
function Scheduled(props: { spaces: Spaces; spaceId: string; there: string; unreachable: boolean }) {
  const [made, setMade] = useState<TaskView>();
  return (
    <div className="ms-workflows">
      {made && <ScheduledNotice task={made} onDismiss={() => setMade(undefined)} />}
      <section aria-label="Scheduled">
        <TasksTable {...props} onCreated={setMade} />
      </section>
    </div>
  );
}

/** A space of a linked Meatspace that lets this one's user operate it: its parts, as one of this one's own. */
export function OperatedSpace(props: {
  link: string;
  name: string;
  space: string;
  marks: boolean;
  linkedChanged: () => void;
  /** Opened for its tasks, not its chat. */
  tasks: boolean;
  /** The link is off or waits for the user's approval: nothing is got from there, its Site included. */
  off: boolean;
}) {
  const { link, name: on, space: id, marks, linkedChanged, tasks, off } = props;
  const { spaces, view, error, refresh, changed } = useOperatedSpaces(link);
  const space = spaces?.find((s) => s.id === linkedId(link, id));
  const unsent = useUnsent(link, id);
  const [boardOpen, setBoardOpen] = useStoredFlag(`meatspace.boardOpen.${linkedId(link, id)}`);
  const dropId = useId();
  const needsYou = useNeedsYou(link, () => {
    linkedChanged();
    return refresh();
  });
  const panel = useId();
  const [tab, setTab] = useState<(typeof PARTS)[number]["value"]>(tasks ? "tracker" : "chat");
  // Led to its tasks while it's already open.
  useEffect(() => {
    if (tasks) setTab("tracker");
  }, [tasks]);
  /** Picking another tab leaves the tasks' address, or a reload would lead back to them. */
  const show = (to: typeof tab) => {
    setTab(to);
    if (tasks && to !== "tracker") navigate(keepingNav({ view: "linked", link, space: id }), { replace: true });
  };
  const [place, setPlace] = useState<FilesPlace>(FILES_START);
  const [terminal, setTerminal] = useState<string>();
  // Once opened, Files stays behind the chat: what's being written there isn't lost.
  const [filesOpened, setFilesOpened] = useState(false);
  if (tab === "files" && !filesOpened) setFilesOpened(true);
  // So does the site, with what's typed in it.
  const [siteOpened, setSiteOpened] = useState(false);
  if (tab === "site" && !siteOpened) setSiteOpened(true);
  // With a space already shown, the tabs stay, and Files with them: what's being written there isn't lost.
  const gone = unsent.reachable === false;
  if ((gone && !space) || (!spaces && error)) return <LinkedSpaceView link={link} name={on} space={id} />;
  if (!space)
    return (
      <section className="ms-space">
        {error || spaces ? (
          <ErrorState message={error ?? `this space isn't there any more on ${on}`} />
        ) : (
          <LoadingState />
        )}
      </section>
    );
  // Named by either id, as what's said there names its own.
  const spaceOf = (named: string) => spaces?.find((s) => s.id === named || linkedParts(s.id)?.space === named);
  const routeTo = (named: string): Route => ({ view: "linked", link, space: linkedParts(named)?.space ?? named });
  if (tab === "site" && !space.siteFolder) setTab("chat");
  const all = view as Spaces;
  const dropped = boardOpen && tab !== "tracker";
  // A linked space's site is made on its own Meatspace.
  const parts = space.siteFolder ? PARTS : PARTS.filter((p) => p.value !== "site");
  return (
    <section className="ms-space" aria-label={space.name}>
      <header className="ms-space-head ms-linked-head">
        <div className="ms-space-titlebar">
          <span className="ms-icon">{!gone && <StateIndicator state={space.state} dot />}</span>
          <div className="ms-space-heading">
            <h1 className="ms-space-title">
              <span className="ms-space-name">{space.name}</span>
            </h1>
            {gone ? <OfflineChip host={on} /> : <MachineChip space={{ host: on }} />}
          </div>
          {marks && !gone && (
            <Menu label="More" items={[needsYouItem(space.needsYou, (marked) => needsYou.set(id, marked))]} />
          )}
        </div>
      </header>
      {error && !gone && <ErrorState message={error} />}
      {needsYou.failed && <ErrorState message={needsYou.failed} onDismiss={needsYou.dismiss} />}
      {space.loggedOut && <ErrorState message={`Its agent CLI is logged out: log in on ${on}`} />}
      <div className="ms-space-tabrow">
        <Tabs
          label="Space"
          tabs={parts}
          value={tab}
          onChange={show}
          panel={panel}
          actions={(t) =>
            t === "tracker" &&
            tab !== "tracker" && (
              <BoardButton dropped={dropped} controls={dropId} onToggle={() => setBoardOpen(!dropped)} />
            )
          }
        />
        {tab === "chat" && !gone && (
          <>
            <ChatBell key={linkedId(link, id)} chat={linkedId(link, id)} />
            <ChatOptions />
          </>
        )}
      </div>
      <ForeignText value>
        {dropped && (
          <BoardDrop
            id={dropId}
            spaces={all}
            space={space.id}
            overChat={tab === "chat"}
            there={on}
            onOwnChat={() => show("chat")}
            unreachable={gone}
          />
        )}
        {/* A path in the chat opens in Files. */}
        <OpenFileContext value={(_, file) => (setPlace({ view: "all", file }), show("files"))}>
          <div className="ms-space-body" data-tab={tab} role="tabpanel" id={panel} aria-labelledby={tabId(panel, tab)}>
            {tab === "chat" &&
              (gone ? (
                // Its controls would do nothing: what was last read, and a box that keeps what's written.
                <LinkedSpaceView link={link} name={on} space={id} bare />
              ) : (
                <Chat space={space} onChange={changed} spaceOf={spaceOf} routeTo={routeTo} tail={unsent.shown} />
              ))}
            {tab === "tracker" && (
              <>
                {gone && <ErrorState message={`${on} can't be reached`} onRetry={() => void refresh()} />}
                <Board
                  key={space.id}
                  spaces={all}
                  space={space.id}
                  there={on}
                  onOwnChat={() => show("chat")}
                  unreachable={gone}
                />
              </>
            )}
            {tab === "scheduled" && (
              <>
                {gone && <ErrorState message={`${on} can't be reached`} onRetry={() => void refresh()} />}
                <Scheduled spaces={all} spaceId={space.id} there={on} unreachable={gone} />
              </>
            )}
            {tab === "terminals" &&
              (gone ? (
                <ErrorState message={`${on} can't be reached`} onRetry={() => void refresh()} />
              ) : (
                <Terminals space={space} open={terminal} onOpen={setTerminal} />
              ))}
            {space.siteFolder &&
              siteOpened &&
              // Its frame would go on working by itself: it's taken down with the link.
              (off ? (
                tab === "site" && (
                  <div className="ms-site">
                    <ErrorState message={`${on} can't be reached`} onRetry={() => void refresh()} />
                  </div>
                )
              ) : (
                <LinkedSite link={link} name={on} space={space} hidden={tab !== "site"} />
              ))}
            {(tab === "files" || filesOpened) && (
              <div style={{ display: tab === "files" ? "contents" : "none" }}>
                {gone && <ErrorState message={`${on} can't be reached`} onRetry={() => void refresh()} />}
                <Files space={space} place={place} onPlace={setPlace} openElsewhere={() => {}} onChange={changed} />
              </div>
            )}
          </div>
        </OpenFileContext>
      </ForeignText>
    </section>
  );
}
