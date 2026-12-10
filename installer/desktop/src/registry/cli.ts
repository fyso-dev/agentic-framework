// Small entry point for live checks: `node src/registry/cli.ts reconcile|list|ports`.
// Prints JSON. The folder comes from FYSO_HOME or the OS default (store.ts) of the channel
// FYSO_CHANNEL names (stable when absent, src/shared/channel.ts).
import { homedir } from "node:os";
import { channelTraits, parseChannel } from "../shared/channel.ts";
import { legacySources, reconcile } from "./legacy.ts";
import { reservedPortBlocks } from "./model.ts";
import { appDataDir, readRegistry } from "./store.ts";

const traits = channelTraits(parseChannel(process.env.FYSO_CHANNEL));
const dir = appDataDir(process.env, process.platform, homedir(), traits.dataFolder);
const command = process.argv[2];
let output: object;
if (command === "reconcile") {
  const { registry, ...report } = await reconcile(dir, legacySources(dir, process.env, homedir(), traits.stateFolder));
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
