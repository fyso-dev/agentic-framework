// Child process for the concurrency test: add `count` environments, one update each.
import { join } from "node:path";
import { addEnvironment } from "../../src/registry/model.ts";
import { newEnvironmentId, updateRegistry } from "../../src/registry/store.ts";
import { localEnvironment } from "./helpers.ts";

const [dir, prefix, count] = process.argv.slice(2) as [string, string, string];
for (let i = 0; i < Number(count); i++) {
  await updateRegistry(dir, (r) => addEnvironment(r, localEnvironment(newEnvironmentId(), join(dir, "projects", `${prefix}-${i}`))));
}
