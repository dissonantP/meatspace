import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// In development the server runs separately; Vite forwards /api and spaces' sites to it.
export default defineConfig({
  plugins: [react()],
  // The first with light-dark(): compiled away, it follows the system's scheme and not the one chosen in the App.
  build: { cssTarget: ["chrome123", "firefox120", "safari17.5"] },
  server: {
    proxy: Object.fromEntries(
      ["/api", "^/site/", "^/linked-site/", "^/flow-editor/"].map((path) => [
        path,
        `http://${process.env.MEATSPACE_ADDR ?? process.env.MEATSTICK_ADDR ?? "127.0.0.1:8095"}`,
      ]),
    ),
  },
});
