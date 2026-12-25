import { defineConfig } from "@playwright/test";
/** Runs against a fresh, already started server. Needs RESOLVE_URL and RESOLVE_SETUP_CODE. */
export default defineConfig({ testDir: "./tests/selfhost", workers: 1, timeout: 60_000, use: { baseURL: process.env.RESOLVE_URL ?? "http://127.0.0.1:8090", trace: "retain-on-failure" } });
