import { HOME_SPACE_ID, isDocName } from "@meatspace/shared";
import { type CSSProperties, Fragment, useId, useRef, useState } from "react";
import { Chat } from "../chat/Chat";
import { ChatBell } from "../chat/ChatBell";
import { ChatOptions } from "../chat/ChatOptions";
import { Files } from "../files/Files";
import { HandedStatus, handedText } from "../handover/HandedStatus";
import { useHanded } from "../handover/handover";
import { Link } from "../Link";
import { SearchResults, useSpaceSearch } from "../navigator/SpaceSearch";
import { usePaneZoom } from "../paneZoom";
import { FILES_START, type FilesPlace, navigate, type Route } from "../route";
import { isPinDrag, PIN_DRAG } from "../shell/pinDrag";
import { SiteTab } from "../site/SiteTab";
import { EnvironmentStatus } from "../spaces/EnvironmentStatus";
import { OfflineChip } from "../spaces/HostOffline";
import { MachineChip } from "../spaces/MachineMark";
import { noSpaceMessage, type Space, type Spaces, useWatching } from "../spaces/spaces";
import { Summary } from "../summary/Summary";
import { PaneEditor } from "../tasks/PaneEditor";
import { WorkflowsTab } from "../tasks/WorkflowsTab";
import { BoardButton, BoardDrop } from "../tracker/BoardDrop";
import { TasksTab } from "../tracker/TasksTab";
import { IconButton } from "../ui/Icon";
import { Menu, type MenuItem } from "../ui/Menu";
import { usePhone } from "../ui/phone";
import { spaceColorStyle } from "../ui/SpaceColorField";
import { StateIndicator } from "../ui/State";
import { EmptyState, ErrorState, LoadingState } from "../ui/StatePatterns";
import { useStoredFlag } from "../ui/storedFlag";
import { Tabs, tabId } from "../ui/Tabs";
import { useAtLeast } from "../ui/useAtLeast";
import { useDragSize } from "../ui/useDragSize";
import { OpenFileContext } from "./openFile";
import { PinButton } from "./PinButton";
import { Subspaces } from "./Subspaces";
import { useSide } from "./side";
import { Terminals } from "./Terminals";
import { TABS, type TabName, tabOf } from "./tabs";
import "../ui/crumbs.css";
import "./space.css";

/** What the pane beside the chat shows for the open space itself: any tab but the chat. */
const OWN_SIDE_TABS = TABS.filter((t) => t.value !== "chat");
const SIDE_VALUES = TABS.map((t) => t.value);

/** On a phone, Summary comes right after Chat. */
const PHONE_TABS = [
  TABS[0],
  ...TABS.filter((t) => t.value === "summary"),
  ...TABS.slice(1).filter((t) => t.value !== "summary"),
];

type Props = {
  spaces: Spaces;
  /** Where opening a space goes. */
  routeTo: (id: string) => Route;
  /** The open tab, as the URL names it; the first tab when it names none (or none that exists). */
  tab?: string;
  onTab: (tab: TabName) => void;
  /** Where the Files tab is, as the URL says; Docs with nothing open when it says nothing. */
  files?: FilesPlace;
  onFiles: (place: FilesPlace, replace?: boolean) => void;
  /** The Site page a link asked for, as the URL says. */
  page?: string;
  /** The site has gone on from that page: the URL stops naming it. */
  onLeftPage?: () => void;
  /** The terminal open in the Terminals tab, as the URL says. */
  terminal?: string;
  onTerminal: (id: string | undefined, replace?: boolean) => void;
  /** The workflow open in the Workflows tab's editor, as the URL says. */
  workflow?: string;
  onWorkflow: (id: string) => void;
  /** From the editor back to the tab's list. */
  onWorkflowList: () => void;
  /** Opens the new-space form with this parent. */
  onNewSpace: (parent: string) => void;
  /** Asks before deleting the space. */
  onDeleteSpace: (space: Space) => void;
  /** The space's ⋯ menu, next to its title. */
  menuFor: (space: Space) => MenuItem[];
};

/** The open space, or the state pattern for why there isn't one, where the space would be. */
export function OpenSpace({ open, ...props }: Props & { open?: string }) {
  const { spaces } = props;
  const space = spaces.space(open);
  if (space) return <SpaceView space={space} {...props} />;
  return (
    <section className="ms-space">
      {spaces.error ? (
        <ErrorState message={spaces.error} onRetry={() => void spaces.refresh()} />
      ) : !spaces.spaces ? (
        <LoadingState />
      ) : open ? (
        <ErrorState message={noSpaceMessage(spaces.match(open))} />
      ) : (
        <EmptyState label="No space open" />
      )}
    </section>
  );
}

/**
 * An open space: a title row (its state, the breadcrumb of its ancestors, its name and ⋯ menu), its tabs
 * (with the chat's options at their end) and the open tab. Its board drops down over the tab, from beside the Tasks tab.
 * With room to spare, the chat has a second tab beside it (Summary unless another was picked), unless closed.
 */
function SpaceView(props: Props & { space: Space }) {
  const { space, spaces, routeTo, tab: name, onTab, menuFor, files = FILES_START } = props;
  const tab = tabOf(name);
  const panel = useId();
  const phone = usePhone();
  const content = usePaneZoom("content");
  const section = useRef<HTMLElement>(null);
  const probe = useRef<HTMLDivElement>(null);
  const roomy = useAtLeast(section, probe);
  const side = useSide<TabName>(SIDE_VALUES, "summary");
  // Whether there's room for the pane, and whether it's open there.
  const splits = roomy && !phone && tab === "chat";
  const beside = splits && !side.closed;
  const {
    panel: pane,
    size: width,
    closing,
    grab,
  } = useDragSize<HTMLElement>(side.width, side.setWidth, "left", {
    close: () => side.setClosed(true),
  });
  const sidePanel = useId();
  // The pane's own space, when it isn't this one (nor gone).
  const other = side.space && side.space !== space.id ? spaces.space(side.space) : undefined;
  const paneSpace = other ?? space;
  const paneTabs = other ? TABS : OWN_SIDE_TABS;
  const paneTab = paneTabs.find((t) => t.value === side.tab)?.value ?? (other ? "chat" : "summary");
  // Another space's chat beside this one is in front of you too.
  useWatching(beside && other && paneTab === "chat" ? other.id : undefined);
  const editor = useKeptEditor(space.id, tab, props.workflow);
  const sideEditor = useSideEditor(paneSpace);
  const followSpace = (id: string | undefined, then: () => void) => {
    const apply = () => {
      side.setSpace(id === space.id ? undefined : id);
      then();
    };
    // Another space in the pane closes its editor.
    if ((id ?? space.id) === paneSpace.id) apply();
    else sideEditor.ask(apply);
  };
  const pickPaneSpace = (id: string) =>
    followSpace(id, () => {
      if (id !== space.id) side.setTab("chat");
    });
  // Where the pane's Files tab is, for the space it was last pointed at (any other space's starts anew).
  const [sideFiles, setSideFiles] = useState<{ space: string; place: FilesPlace }>();
  const paneFiles = sideFiles?.space === paneSpace.id ? sideFiles.place : FILES_START;
  /** A path in a chat opens in the pane's Files tab, pointed at the chat's space; with the pane closed or no room for it, in the Files tab. */
  const openFile = (target: string, path: string) => {
    // A doc opens rendered in Docs at once, not as raw text in All.
    const place: FilesPlace =
      path.endsWith(".md") && isDocName(path.slice(0, -3))
        ? { view: "docs", doc: path.slice(0, -3) }
        : { view: "all", file: path };
    if (!beside) return props.onFiles(place);
    followSpace(target, () => {
      side.setTab("files");
      setSideFiles({ space: target, place });
    });
  };
  // Each space's board stays as you left it, through other tabs, other spaces and reloads.
  const [boardOpen, setBoardOpen] = useStoredFlag(`meatspace.boardOpen.${space.id}`);
  const dropId = useId();
  const dropped = boardOpen && tab !== "tracker";
  const [dropping, setDropping] = useState(false);
  const [siteOf, setSiteOf] = useState<string>();
  if (tab === "site" && siteOf !== space.id) setSiteOf(space.id);
  const siteSeen = tab === "site" || siteOf === space.id;
  const editing = tab === "tasks" && !!editor;
  const handed = useHanded(space.id);
  return (
    <OpenFileContext.Provider value={openFile}>
      <section
        ref={section}
        className="ms-space"
        aria-label={space.name}
        style={width ? ({ "--side-w": `${width}px` } as CSSProperties) : undefined}
      >
        <div ref={probe} className="ms-space-probe" aria-hidden />
        <header
          className={space.color ? "ms-space-head colored" : "ms-space-head"}
          style={spaceColorStyle(space.color)}
        >
          <div className="ms-space-titlebar">
            <span className="ms-icon">
              <StateIndicator state={space.state} dot />
            </span>
            <Breadcrumb ancestors={spaces.ancestorsOf(space)} routeTo={routeTo} />
            {/* One line, but on a phone the machine goes under the title, so neither is cut short for the other. */}
            <div className="ms-space-heading">
              <h1 className="ms-space-title">
                <span className="ms-space-name" title={space.name}>
                  {space.name}
                </span>
              </h1>
              {/* The offline chip names the machine itself. */}
              {spaces.severalMachines && !space.offlineHost && !space.asleepHost && <MachineChip space={space} />}
              <OfflineChip host={space.offlineHost} asleep={space.asleepHost} />
            </div>
            <Menu label="More" items={menuFor(space)} />
            {/* In the title row, which has room to spare: the tab row hasn't on a phone. */}
            <PinButton space={space} tab={tab} />
          </div>
          <div className="ms-space-tabrow">
            <Tabs
              label="Space"
              tabs={phone ? PHONE_TABS : TABS}
              value={tab}
              // The Workflows tab comes back to its open editor.
              onChange={(t) => (t === "tasks" && editor ? props.onWorkflow(editor) : onTab(t))}
              panel={panel}
              actions={(t) =>
                t === "tracker" &&
                tab !== "tracker" && (
                  <BoardButton dropped={dropped} controls={dropId} onToggle={() => setBoardOpen(!dropped)} />
                )
              }
            />
            {tab === "chat" && (
              <>
                <ChatBell key={space.id} chat={space.id} />
                <ChatOptions />
              </>
            )}
            {/* A phone has one pane, and Search in the top bar for it: the tabs get the room. */}
            {!phone && (
              <PanePicker
                spaces={spaces}
                current={space}
                onPick={(id) => navigate(routeTo(id))}
                label="Space in the main pane"
              />
            )}
            {beside && (
              <div className="ms-space-side-tabs">
                <Tabs
                  label="Beside the chat"
                  tabs={paneTabs}
                  value={paneTab}
                  onChange={side.setTab}
                  panel={sidePanel}
                />
                <PinButton space={paneSpace} tab={paneTab} />
                <PanePicker spaces={spaces} current={paneSpace} onPick={pickPaneSpace} />
                {other && spaces.severalMachines && <MachineChip space={other} />}
                {other && (
                  <button type="button" className="ms-pane-follow" onClick={() => followSpace(undefined, () => {})}>
                    Follow {space.name}
                  </button>
                )}
              </div>
            )}
            {/* One button at the row's end either way, so it stays put, and keeps focus, as the pane comes and goes. */}
            {splits && (
              <IconButton
                name="side"
                label={side.closed ? "Open the right panel" : "Close the right panel"}
                className="ghost ms-side-toggle"
                aria-expanded={!side.closed}
                onClick={() => side.setClosed(!side.closed)}
              />
            )}
          </div>
        </header>
        <EnvironmentStatus host={space.host} onDelete={() => props.onDeleteSpace(space)} />
        {handed && (
          <HandedStatus
            grant={handed}
            onRemoved={() => {
              // This one is gone: on to the nearest above that stays.
              const gone = new Set(handed.spaces.map((s) => s.id));
              const up = spaces.ancestorsOf(space).findLast((a) => !gone.has(a.id));
              navigate(routeTo(up?.id ?? HOME_SPACE_ID));
              void spaces.refresh();
            }}
          />
        )}
        {dropped && <BoardDrop id={dropId} spaces={spaces} space={space.id} overChat={tab === "chat"} />}
        <div className="ms-space-split ms-pane" {...content}>
          <div
            className="ms-space-body"
            data-tab={tab}
            data-editor={editing || undefined}
            role="tabpanel"
            id={panel}
            aria-labelledby={tabId(panel, tab)}
          >
            {(tab !== "site" || handed) && !editing && (
              <TabBody {...props} tab={tab} files={files} onEditWorkflow={props.onWorkflow} />
            )}
            {/* Once open, the editor stays mounted (hidden) behind the other tabs, with its unsaved changes. */}
            {editor && (
              <PaneEditor
                key={`${space.id}:${editor}`}
                spaces={spaces}
                spaceId={space.id}
                id={editor}
                hidden={!editing}
                keeps={(to) =>
                  to.view === "space" &&
                  !to.embed &&
                  to.space === space.id &&
                  (to.tab !== "tasks" || to.workflow === editor)
                }
                onBack={props.onWorkflowList}
                onOpen={props.onWorkflow}
              />
            )}
            {/* Once opened, the site stays mounted (hidden) while you use the other tabs, keeping its scroll, forms and scripts. */}
            {siteSeen && !handed && (
              <SiteTab
                key={space.id}
                space={space}
                page={tab === "site" ? props.page : undefined}
                onLeftPage={props.onLeftPage}
                onCreated={() => void spaces.refresh()}
                hidden={tab !== "site"}
              />
            )}
          </div>
          {(beside || sideEditor.open) && (
            <section
              hidden={!beside}
              ref={pane}
              className="ms-space-side"
              aria-label="Beside the chat"
              data-dropping={dropping || undefined}
              data-closing={closing || undefined}
              onDragOver={(e) => {
                if (!isPinDrag(e.dataTransfer.types)) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = "copy";
                setDropping(true);
              }}
              onDragLeave={(e) => e.currentTarget.contains(e.relatedTarget as Node | null) || setDropping(false)}
              onDrop={(e) => {
                setDropping(false);
                const id = e.dataTransfer.getData(PIN_DRAG);
                if (!id) return;
                e.preventDefault();
                pickPaneSpace(id);
              }}
            >
              <hr className="ms-grab ms-side-grab" aria-label="Resize the pane beside the chat" {...grab} />
              <Side
                hidden={!beside}
                editor={sideEditor}
                // Pinned to a space, the pane stays on it wherever the main pane goes.
                keeps={(to) =>
                  to.view === "space" && !to.embed && (side.space === paneSpace.id || to.space === paneSpace.id)
                }
                key={paneSpace.id}
                {...props}
                space={paneSpace}
                sideTab={paneTab}
                panel={sidePanel}
                files={paneFiles}
                onFiles={(place) => setSideFiles({ space: paneSpace.id, place })}
              />
            </section>
          )}
        </div>
      </section>
    </OpenFileContext.Provider>
  );
}

/**
 * The main pane's editor: the workflow the URL names, kept while its space's other tabs show (their
 * URLs don't name it).
 */
function useKeptEditor(space: string, tab: TabName, workflow?: string) {
  const [kept, setKept] = useState<{ space: string; id: string }>();
  const onTab = tab === "tasks";
  const id = onTab ? workflow : kept?.space === space ? kept.id : undefined;
  if (kept?.id !== id || (id && kept?.space !== space)) setKept(id ? { space, id } : undefined);
  return id;
}

/**
 * The editor in the pane beside the chat, which the URL doesn't name. `ask` runs what would close it,
 * after asking if it has unsaved changes.
 */
function useSideEditor(pane: Space) {
  const [kept, setKept] = useState<{ space: string; id: string }>();
  const [dirty, setDirty] = useState(false);
  const [asking, setAsking] = useState<{ proceed: () => void }>();
  if (kept && kept.space !== pane.id) setKept(undefined);
  const ask = (then: () => void) => {
    if (!dirty) return then();
    setAsking({
      proceed: () => {
        setAsking(undefined);
        setDirty(false);
        then();
      },
    });
  };
  return {
    open: kept?.space === pane.id ? kept.id : undefined,
    edit: (id: string) => setKept({ space: pane.id, id }),
    close: () => ask(() => setKept(undefined)),
    onDirty: setDirty,
    ask,
    asking,
    cancel: () => setAsking(undefined),
  };
}

type BodyProps = Omit<Props, "tab" | "files" | "workflow" | "onWorkflow" | "onWorkflowList"> & {
  space: Space;
  tab: TabName;
  files: FilesPlace;
  onEditWorkflow: (id: string) => void;
};

/** The tabs of a handed space whose matter is the other Meatspace's now: nothing is run or made in them here. */
const MOVED: Partial<Record<TabName, string>> = {
  terminals: "Terminals are",
  tracker: "Tasks are",
  tasks: "Workflows and schedules are",
  site: "The Site is",
  files: "Files are",
};

/** What a tab shows. */
function TabBody({
  space,
  spaces,
  routeTo,
  tab,
  files,
  onFiles,
  terminal,
  onTerminal,
  onNewSpace,
  onEditWorkflow,
}: BodyProps) {
  const handed = useHanded(space.id);
  const readOnly = !!handed;
  const moved = handed && MOVED[tab];
  if (handed && moved)
    return <EmptyState label={handed.state === "done" ? `${moved} with ${handed.to} now` : handedText(handed)} />;
  switch (tab) {
    case "chat":
      return (
        <Chat
          key={space.id}
          space={space}
          onChange={spaces.refresh}
          spaceOf={spaces.space}
          routeTo={routeTo}
          readOnly={readOnly}
        />
      );
    case "subspaces":
      return (
        <Subspaces
          space={space}
          subspaces={spaces.childrenOf(space.id)}
          routeTo={routeTo}
          onNewSpace={onNewSpace}
          readOnly={readOnly}
        />
      );
    case "summary":
      return <Summary spaceId={space.id} />;
    case "terminals":
      return <Terminals key={space.id} space={space} open={terminal} onOpen={onTerminal} />;
    case "tracker":
      return <TasksTab key={space.id} spaces={spaces} spaceId={space.id} />;
    case "tasks":
      return <WorkflowsTab key={space.id} spaces={spaces} spaceId={space.id} onEdit={onEditWorkflow} />;
    case "site":
      return <SiteTab key={space.id} space={space} onCreated={() => void spaces.refresh()} />;
    case "files":
      return (
        <Files
          key={space.id}
          space={space}
          place={files}
          onPlace={onFiles}
          onChange={() => void spaces.refresh()}
          openElsewhere={(id, doc) => {
            const to = routeTo(id);
            if (to.view === "space") navigate({ ...to, tab: "files", files: { view: "docs", doc } });
          }}
        />
      );
  }
}

/**
 * What the pane beside the chat shows: the tab picked in its strip, which sits in the header beside the
 * space's. Where it is in Files or Terminals is its own, not the URL's, which is the chat's.
 */
function Side({
  sideTab,
  panel,
  files,
  onFiles,
  hidden,
  editor,
  keeps,
  ...props
}: Props & {
  space: Space;
  sideTab: TabName;
  panel: string;
  files: FilesPlace;
  onFiles: (place: FilesPlace) => void;
  /** The pane is out of sight, kept only for its editor. */
  hidden: boolean;
  editor: ReturnType<typeof useSideEditor>;
  keeps: (to: Route) => boolean;
}) {
  const [terminal, setTerminal] = useState<string>();
  const editing = sideTab === "tasks" && !!editor.open;
  return (
    <div
      className="ms-space-body"
      data-tab={sideTab}
      data-editor={editing || undefined}
      role="tabpanel"
      id={panel}
      aria-labelledby={tabId(panel, sideTab)}
    >
      {!hidden && !editing && (
        <TabBody
          {...props}
          tab={sideTab}
          files={files}
          onFiles={onFiles}
          terminal={terminal}
          onTerminal={setTerminal}
          onEditWorkflow={editor.edit}
        />
      )}
      {editor.open && (
        <PaneEditor
          key={editor.open}
          spaces={props.spaces}
          spaceId={props.space.id}
          id={editor.open}
          hidden={hidden || !editing}
          keeps={keeps}
          onBack={editor.close}
          onOpen={editor.edit}
          onDirty={editor.onDirty}
          closing={editor.asking && { ...editor.asking, stay: editor.cancel }}
        />
      )}
    </div>
  );
}

/**
 * The text box ending a pane's tab row (the main pane's too): it shows the space the pane is on, and typing searches the spaces;
 * picking one (this one included) puts the whole pane on it.
 */
function PanePicker({
  spaces,
  current,
  onPick,
  label = "Space in the pane",
}: {
  spaces: Spaces;
  current: Space;
  onPick: (id: string) => void;
  label?: string;
}) {
  const [focused, setFocused] = useState(false);
  const search = useSpaceSearch(spaces.spaces ?? [], (s) => {
    onPick(s.id);
    setFocused(false);
    input.current?.blur();
  });
  const input = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const listId = useId();
  const { query, setQuery, matches, active, onKeyDown, searching } = search;
  return (
    <div ref={box} className="ms-pane-pick">
      <input
        ref={input}
        type="text"
        role="combobox"
        aria-label={label}
        aria-expanded={searching}
        aria-controls={listId}
        aria-activedescendant={searching && matches.length ? `${listId}-${active}` : undefined}
        title={current.name}
        autoComplete="off"
        spellCheck={false}
        value={focused ? query : current.name}
        placeholder={current.name}
        onFocus={() => setFocused(true)}
        onBlur={(e) => {
          // Clicking a match moves focus into the list; that isn't leaving.
          if (box.current?.contains(e.relatedTarget as Node | null)) return;
          setFocused(false);
          setQuery("");
        }}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={onKeyDown}
      />
      {searching && (
        <div className="ms-pane-pick-results">
          <SearchResults search={search} listId={listId} />
        </div>
      )}
    </div>
  );
}

/** The space's ancestors from the top, each a link to that space; nothing at the top level. */
function Breadcrumb({ ancestors, routeTo }: { ancestors: Space[]; routeTo: Props["routeTo"] }) {
  if (!ancestors.length) return null;
  return (
    <nav className="ms-crumbs" aria-label="Parent spaces">
      {ancestors.map((a) => (
        <Fragment key={a.id}>
          <Link to={routeTo(a.id)} title={a.name}>
            {a.name}
          </Link>
          <span className="ms-crumbs-sep">/</span>
        </Fragment>
      ))}
    </nav>
  );
}
