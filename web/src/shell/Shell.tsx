import "./shell.css";
import "./activity-toasts.css";
import { HOME_SPACE_ID } from "@meatspace/shared";
import { useMemo } from "react";
import { Admin } from "../admin/Admin";
import { Navigator } from "../navigator/Navigator";
import { NavigatorLayout } from "../navigator/NavigatorLayout";
import { useNavigator } from "../navigator/useNavigator";
import { backTo, goBack, navigate, type Route } from "../route";
import { ShortcutsOverlay } from "../shortcuts/ShortcutsOverlay";
import { OpenSpace } from "../space/SpaceView";
import { useLookingAt, useReview, useSpaces, useWatching, withSeen } from "../spaces/spaces";
import { useSpaceActions } from "../spaces/useSpaceActions";
import { ActivityToasts } from "./ActivityToasts";
import { useActivity } from "./activity";
import { ConnectionLost } from "./ConnectionLost";
import { useDock } from "./dock";
import { lastPlace, useLastPlace } from "./lastPlace";
import { StatusBar } from "./StatusBar";
import { useServerNotice } from "./serverNotice";
import { useSpaceLink } from "./spaceLink";
import { useSpaceTabs } from "./spaceTabs";
import { TopBar } from "./TopBar";

/** The App: the top bar over the navigator and the open space, or over Admin, over the status bar. */
export function Shell({ route, onError }: { route: Route; onError: (e: unknown) => void }) {
  const polled = useSpaces(onError);
  const notice = useServerNotice(polled.lost);
  useSpaceLink(route, polled);
  useLastPlace(route, polled);
  useSpaceTabs(route);
  const nav = useNavigator(route);
  const dock = useDock(route, polled, nav.routeTo);
  const looking = useLookingAt(polled.space(dock.open), !nav.coversSpace);
  const reviewing = useReview(looking, polled.refresh);
  useWatching(looking?.id);
  const activity = useActivity(polled.spaces, looking?.id);
  const spaces = useMemo(() => withSeen(polled, reviewing), [polled, reviewing]);
  const tab = route.view === "space" ? route.tab : undefined;
  const actions = useSpaceActions(spaces, nav, dock);
  const admin = route.view === "admin";
  const closeAdmin = () => goBack(lastPlace());
  return (
    <div className="ms ms-shell">
      <TopBar
        nav={admin ? { open: false, toggle: closeAdmin } : nav}
        dock={dock}
        spaces={spaces}
        onNewSpace={() => actions.newSpace(HOME_SPACE_ID)}
        admin={admin}
        onAdmin={() => (admin ? closeAdmin() : navigate({ view: "admin" }))}
      />
      <main className="ms-body">
        {admin ? (
          <Admin section={route.section} item={route.item} spaces={spaces} close={closeAdmin} />
        ) : (
          <NavigatorLayout
            nav={nav}
            navigator={<Navigator data={spaces} dock={dock} open={dock.open} nav={nav} actions={actions} />}
          >
            <OpenSpace
              spaces={spaces}
              open={dock.open}
              routeTo={nav.routeTo}
              tab={tab}
              menuFor={actions.menuFor}
              onTab={(t) => route.view === "space" && navigate({ ...route, tab: t })}
              files={route.view === "space" ? route.files : undefined}
              onFiles={(files, replace) =>
                route.view === "space" && navigate({ ...route, tab: "files", files }, { replace })
              }
              terminal={route.view === "space" ? route.terminal : undefined}
              onTerminal={(terminal, replace) =>
                route.view === "space" && navigate({ ...route, tab: "terminals", terminal }, { replace })
              }
              workflow={route.view === "space" ? route.workflow : undefined}
              onWorkflow={(workflow) => route.view === "space" && navigate({ ...route, tab: "tasks", workflow })}
              onWorkflowList={() => route.view === "space" && backTo({ ...route, tab: "tasks", workflow: undefined })}
              onNewSpace={actions.newSpace}
              onCommit={dock.pin}
            />
          </NavigatorLayout>
        )}
      </main>
      <ActivityToasts shown={activity.shown} onOpen={(id) => navigate(nav.routeTo(id))} onDismiss={activity.dismiss} />
      <ConnectionLost notice={notice} />
      <StatusBar />
      {actions.dialogs}
      <ShortcutsOverlay />
    </div>
  );
}
