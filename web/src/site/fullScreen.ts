/**
 * Whether this is the installed app, which has no tabs: a page opened "in a new one" there fills the
 * screen with no way back.
 */
const installed = () => typeof matchMedia === "function" && matchMedia("(display-mode: standalone)").matches;

/** Where a full-screen link opens: in the installed app this window, so Back returns to the App. */
export const fullScreenTarget = () => (installed() ? undefined : "_blank");

export function openFullScreen(url: string) {
  if (installed()) location.assign(url);
  else window.open(url, "_blank", "noopener");
}
