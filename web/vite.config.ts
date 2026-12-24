import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// In development the server runs separately; Vite forwards /api and spaces' sites to it.
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: Object.fromEntries(
      ["/api", "^/site/", "^/flow-editor/"].map((path) => [
        path,
        `http://${process.env.MEATSPACE_ADDR ?? process.env.MEATSTICK_ADDR ?? "127.0.0.1:8095"}`,
      ]),
    ),
  },
});
