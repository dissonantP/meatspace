// The app's saved settings were stored under `meatstick.*` before the rename. Copy them to
// `meatspace.*` once, before anything reads them, so a browser keeps its layout and look.
// The old keys stay, so a tab still running the old build keeps working.
const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i));
for (const key of keys) {
  if (!key?.startsWith("meatstick.")) continue;
  const next = `meatspace.${key.slice("meatstick.".length)}`;
  const value = localStorage.getItem(key);
  if (value !== null && localStorage.getItem(next) === null) localStorage.setItem(next, value);
}
// The old dock's tabs, which the server's pins replaced.
localStorage.removeItem("meatspace.dock");
