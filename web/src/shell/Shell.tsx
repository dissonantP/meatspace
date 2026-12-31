import "./shell.css";
import "./activity-toasts.css";
import { HOME_SPACE_ID, linkedId } from "@meatspace/shared";
import { type CSSProperties, useEffect, useMemo } from "react";
import { Admin } from "../admin/Admin";
import { Daily } from "../daily/Daily";
import { listed } from "../linked/LinkedList";
import { LinkedSpace } from "../linked/LinkedSpace";
import { useLinked } from "../linked/linked";
import { Navigator } from "../navigator/Navigator";
import { NavigatorLayout } from "../navigator/NavigatorLayout";
import { useNavigator } from "../navigator/useNavigator";
import { useNavShortcuts } from "../navigator/useNavShortcuts";
import { active, needPath, OVERVIEW_POLL_MS, OverviewContext, usePolledOverview } from "../overview/overview";
import { useNeedPopups } from "../overview/popups";
import { clearActivePane, usePaneZoom, useZoom } from "../paneZoom";
import { backTo, cameFrom, goBack, navigate, type Route } from "../route";
import { ShortcutsOverlay } from "../shortcuts/ShortcutsOverlay";
import { useShortcutSettings } from "../shortcuts/store";
import { OpenSpace } from "../space/SpaceView";
import { tabOf } from "../space/tabs";
import { useLookingAt, useReview, useSpaces, useWatching, withSeen } from "../spaces/spaces";
import { useSpaceActions } from "../spaces/useSpaceActions";
import { Tracker } from "../tracker/Tracker";
import { ErrorState } from "../ui/StatePatterns";
import { ZoomHint } from "../ui/ZoomHint";
import { ActivityToasts, NeedsPopup } from "./ActivityToasts";
import { useActivity } from "./activity";
import { ConnectionLost } from "./ConnectionLost";
import { lastPlace, useLastPlace } from "./lastPlace";
import { PinsContext, usePinList } from "./pins";
import { StatusBar } from "./StatusBar";
import { useServerNotice } from "./serverNotice";
import { useSpaceLink } from "./spaceLink";
import { useSpaceTabs } from "./spaceTabs";
import { TopBar } from "./TopBar";

/** The App: the top bar over the navigator and the open space, the tracker or the daily goals, or over Admin, over the status bar. */
export function Shell({ route, onError }: { route: Route; onError: (e: unknown) => void }) {
  const polled = useSpaces(onError);
  const notice = useServerNotice(polled.lost);
  useSpaceLink(route, polled);
  useLastPlace(route, polled);
  useSpaceTabs(route);
  const nav = useNavigator(route);
  const open = route.view === "space" ? route.space : undefined;
  const looking = useLookingAt(polled.space(open), !nav.coversSpace);
  const reviewing = useReview(looking, polled.refresh);
  // A linked space in view is watched by both its ids, so it doesn't alert either.
  const linkedOpen = route.view === "linked" ? linkedId(route.link, route.space) : undefined;
  const lookingLinked = useLookingAt(linkedOpen, !nav.coversSpace);
  useWatching(looking?.id ?? lookingLinked);
  const activity = useActivity(polled.spaces, looking?.id);
  const spaces = useMemo(() => withSeen(polled, reviewing), [polled, reviewing]);
  const tab = route.view === "space" ? route.tab : undefined;
  const pins = usePinList(onError);
  const linked = useLinked();
  const actions = useSpaceActions(spaces, nav);
  const admin = route.view === "admin";
  const overview = usePolledOverview(admin ? OVERVIEW_POLL_MS.admin : OVERVIEW_POLL_MS.elsewhere);
  const needs = active(overview.value?.needs);
  // Admin shows the list on Overview, its first section.
  const reading = admin && (route.section === "overview" || route.section === undefined);
  const popups = useNeedPopups(overview.value?.needs, reading);
  /** The space and tab showing, which a pin of them marks. */
  const openPin = route.view === "space" ? { space: route.space, tab: tabOf(route.tab) } : undefined;
  useShortcutSettings();
  useNavShortcuts(spaces, nav, pins, openPin, !!linked.value?.some(listed));
  // The frame is all of it but a space's content, whose own zoom SpaceView sets; the split's widths need both.
  const { style, ...frame } = usePaneZoom("frame");
  const sizes = { ...style, "--content-zoom": useZoom("content") } as CSSProperties;
  // In Admin the keys set the text size its Appearance section shows, though the button that opened it is in the frame.
  useEffect(() => {
    if (admin) clearActivePane();
  }, [admin]);
  const closeAdmin = () => goBack(lastPlace());
  return (
    <PinsContext value={pins}>
      <OverviewContext value={overview}>
        <div className="ms ms-shell" {...(admin ? undefined : frame)} style={sizes}>
          <TopBar
            nav={admin ? { open: false, toggle: closeAdmin } : nav}
            spaces={spaces}
            onNewSpace={() => actions.newSpace(HOME_SPACE_ID)}
            admin={admin}
            onAdmin={() => (admin ? closeAdmin() : navigate({ view: "admin" }))}
            tracker={route.view === "tracker"}
            onTracker={() => nav.openPage("tracker")}
            openPin={openPin}
            onOpenPin={({ pin, space }) => nav.openSpace(space, pin.tab)}
            needs={{
              count: needs.length,
              open: () =>
                navigate(
                  needs.length === 1 && needs[0] ? needPath(needs[0].id) : { view: "admin", section: "overview" },
                ),
            }}
          />
          {pins.error && <ErrorState message={pins.error} onDismiss={pins.dismissError} />}
          <ConnectionLost notice={notice} routeTo={nav.routeTo} />
          <NeedsPopup {...popups} open={(id) => navigate(id ? needPath(id) : { view: "admin", section: "overview" })} />
          <div className="ms-toasts-place">
            <ActivityToasts
              shown={activity.shown}
              onOpen={(id) => navigate(nav.routeTo(id))}
              onDismiss={activity.dismiss}
            />
          </div>
          <main className="ms-body">
            {admin ? (
              <Admin section={route.section} item={route.item} part={route.part} spaces={spaces} close={closeAdmin} />
            ) : (
              <NavigatorLayout
                nav={nav}
                navigator={
                  <Navigator
                    data={spaces}
                    open={open}
                    openPin={openPin}
                    page={route.view === "tracker" || route.view === "daily" ? route.view : undefined}
                    linked={linked.value ?? []}
                    linkedChanged={() => void linked.refresh()}
                    openedLinked={route.view === "linked" ? route : undefined}
                    nav={nav}
                    actions={actions}
                  />
                }
              >
                {route.view === "linked" ? (
                  <LinkedSpace
                    key={`${route.link}/${route.space}`}
                    link={route.link}
                    info={linked.value?.find((l) => l.id === route.link)}
                    space={route.space}
                    tasks={!!route.tasks}
                    loading={!linked.value && !linked.error}
                    linkedChanged={() => void linked.refresh()}
                  />
                ) : route.view === "tracker" ? (
                  <Tracker spaces={spaces} space={route.space} routeTo={nav.routeTo} />
                ) : route.view === "daily" ? (
                  <Daily spaces={spaces} day={route.day} />
                ) : (
                  <OpenSpace
                    spaces={spaces}
                    open={open}
                    routeTo={nav.routeTo}
                    tab={tab}
                    menuFor={actions.menuFor}
                    onTab={(t) => route.view === "space" && navigate({ ...route, tab: t })}
                    files={route.view === "space" ? route.files : undefined}
                    onFiles={(files, replace) =>
                      route.view === "space" && navigate({ ...route, tab: "files", files }, { replace })
                    }
                    page={route.view === "space" ? route.page : undefined}
                    onLeftPage={() =>
                      route.view === "space" && navigate({ ...route, page: undefined }, { replace: true })
                    }
                    terminal={route.view === "space" ? route.terminal : undefined}
                    onTerminal={(terminal, replace) =>
                      route.view === "space" && navigate({ ...route, tab: "terminals", terminal }, { replace })
                    }
                    workflow={route.view === "space" ? route.workflow : undefined}
                    onWorkflow={(workflow) => route.view === "space" && navigate({ ...route, tab: "tasks", workflow })}
                    onWorkflowList={() => {
                      if (route.view !== "space") return;
                      // Opened from a task card's schedule, Back goes to the tracker it was on.
                      if (cameFrom()?.startsWith("/tracker")) history.back();
                      else backTo({ ...route, tab: "tasks", workflow: undefined });
                    }}
                    onNewSpace={actions.newSpace}
                    onDeleteSpace={actions.deleteSpace}
                  />
                )}
              </NavigatorLayout>
            )}
          </main>
          <StatusBar />
          {actions.dialogs}
          <ZoomHint />
          <ShortcutsOverlay />
        </div>
      </OverviewContext>
    </PinsContext>
  );
}
