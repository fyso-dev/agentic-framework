// Small entry point for live checks: `node src/registry/cli.ts reconcile|list|ports`.
// Prints JSON. The folder comes from FYSO_HOME or the OS default (store.ts).
import { legacySources, reconcile } from "./legacy.ts";
import { reservedPortBlocks } from "./model.ts";
import { appDataDir, readRegistry } from "./store.ts";

const dir = appDataDir();
const command = process.argv[2];
let output: object;
if (command === "reconcile") {
  const { registry, ...report } = await reconcile(dir, legacySources(dir));
  output = { ...report, environments: registry.environments.length };
} else if (command === "list") {
  output = await readRegistry(dir);
} else if (command === "ports") {
  output = { blocks: reservedPortBlocks(await readRegistry(dir)) };
} else {
  console.error("usage: cli.ts reconcile|list|ports");
  process.exit(2);
}
console.log(JSON.stringify({ dataDir: dir, ...output }, null, 2));
