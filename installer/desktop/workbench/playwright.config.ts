import { defineConfig } from "@playwright/test";
import { join } from "node:path";
import { tmpdir } from "node:os";

const dir = process.env.FYSO_SMOKE_DIR ?? join(tmpdir(), "fyso-workbench-list");
export default defineConfig({
  testDir: ".",
  workers: 1,
  timeout: 65 * 60_000,
  outputDir: join(dir, "test-results"),
  reporter: [["list"], ["html", { outputFolder: join(dir, "report"), open: "never" }]],
});
