import { defineConfig } from "vitest/config";
import { cleanEnv } from "./scripts/clean-env.ts";
import { makeRoot } from "./vitest.tmp.ts";

cleanEnv();
// Set here, in the main process before any worker starts, so workers inherit it.
process.env.TMPDIR = makeRoot();

export default defineConfig({});
