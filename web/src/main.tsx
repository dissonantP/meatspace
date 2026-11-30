import "./migrateStorage";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "@fontsource/ibm-plex-sans-condensed/latin-400.css";
import "@fontsource/ibm-plex-sans-condensed/latin-400-italic.css";
import "@fontsource/ibm-plex-sans-condensed/latin-600.css";
import "./styles.css";
// The new App's tokens and base styles, scoped to `.ms`; after styles.css so they win its ties.
import "./ui/tokens.css";
import "./ui/base.css";
import "./appearance/fonts";
import { followAlertTaps, registerWorker } from "./admin/push";
import { applySavedLook } from "./appearance/look";
import { watchKeyboard } from "./shell/keyboard";
import { restoreLastPlace } from "./shell/lastPlace";
import { applyTextSize, savedTextSize } from "./textSize";
import { installTextZoom } from "./textZoom";

applyTextSize(savedTextSize());
applySavedLook();
installTextZoom();
watchKeyboard();
// An old Debug link (a hash on the root, from before the App had URLs) still opens Debug.
if (location.pathname === "/" && location.hash) history.replaceState(null, "", `/debug${location.hash}`);
restoreLastPlace();
followAlertTaps();
registerWorker();

const root = document.getElementById("root");
if (!root) throw new Error("missing #root");

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
