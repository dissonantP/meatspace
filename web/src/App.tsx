import { HealthResponse, SetupStatus } from "@meatspace/shared";
import { useCallback, useEffect, useState } from "react";
import { api, errorText, Unauthorized } from "./api";
import { AuthPage } from "./auth/AuthPage";
import { FirstRunPassword, FirstRunSetup } from "./auth/FirstRun";
import { Login } from "./auth/Login";
import { Debug } from "./debug/Debug";
import { Link } from "./Link";
import { learnMeatspaceHost } from "./meatspaceHost";
import { useRoute } from "./route";
import { Embed } from "./shell/Embed";
import { Shell } from "./shell/Shell";
import { ErrorState } from "./ui/StatePatterns";
import { Wordmark } from "./Wordmark";

/** The server shows the UI at a space's site page only to log in there. */
const onSitePage = location.pathname.startsWith("/site/");

/**
 * First run until it's done, the login page until you're in, then the App, or Debug at its own URL.
 */
export function App() {
  // undefined while checking.
  const [setup, setSetup] = useState<SetupStatus>();
  const [loggedIn, setLoggedIn] = useState<boolean>();
  const route = useRoute();

  // Any 401 sends you back to the login page; screens show other failures themselves.
  const onError = useCallback((e: unknown) => {
    if (e instanceof Unauthorized) setLoggedIn(false);
  }, []);

  const load = useCallback(() => {
    api("/api/health")
      .then((res) => res.json())
      .then((body) => {
        learnMeatspaceHost(HealthResponse.parse(body).host);
        setLoggedIn(true);
      })
      .catch(onError);
  }, [onError]);

  useEffect(load, [load]);
  const [setupError, setSetupError] = useState<string>();
  const loadSetup = useCallback(() => {
    setSetupError(undefined);
    api("/api/setup")
      .then(async (res) => setSetup(SetupStatus.parse(await res.json())))
      .catch((e) => setSetupError(errorText(e)));
  }, []);
  useEffect(loadSetup, [loadSetup]);

  const loggedInNow = () => {
    // A space's site page asked for the login: now it shows.
    if (onSitePage) return location.reload();
    setLoggedIn(true);
    load();
  };

  if (setupError)
    return (
      <AuthPage>
        <ErrorState message={setupError} onRetry={loadSetup} />
      </AuthPage>
    );
  if (!setup) return null;
  if (setup.firstRun && !setup.passwordSet)
    return (
      <FirstRunPassword
        onSet={() => {
          setSetup({ ...setup, passwordSet: true });
          loggedInNow();
        }}
      />
    );
  if (loggedIn === false || onSitePage) return <Login onLoggedIn={loggedInNow} />;
  if (setup.firstRun) {
    if (!loggedIn) return null;
    return <FirstRunSetup onStarted={() => setSetup({ ...setup, firstRun: false })} />;
  }
  // The App's shell shows at once, with its loading state; its own 401 sends you to the login page
  // (so logged out, it shows briefly first). The session check above gates only Debug.
  if (route.view === "space" && route.embed) return <Embed space={route.space} onError={onError} />;
  if (route.view !== "debug") return <Shell route={route} onError={onError} />;
  if (!loggedIn) return null;
  return (
    <>
      <nav className="tabs topbar">
        <Link className="debug-home" to={{ view: "home" }}>
          <Wordmark />
        </Link>
        <span className="health">Debug</span>
      </nav>
      <Debug />
    </>
  );
}
