// An environment brought from Fyso Business end to end, against the fake Biz of driver/fake-biz.ts
// (no real account can sign in on a runner): the app's sign-in hands the authorization URL to the
// "browser" (here the driver follows it; the fake approves at once), the organization screen,
// the create form, the install and the extension's connection step. Then what a person relies on:
// the grant in the project, the access the list shows (the extension's /access verdict, read by
// the app), the panel's "Sign in with Fyso Biz" completing against the fake. Then the extension
// updated through the panel's own action (fyso-ext-install, MODE=update, to a new commit of the
// checkout) and its two scheduled workflows run once through Dagu, as the panel starts them; Stop
// and Start from the list. On Windows no window of the environment may show the whole time. One
// driver for Linux, macOS and Windows (natively there).
//
//   FYSO_SMOKE_DIR        an empty folder for this run's app data, projects and evidence
//   FYSO_LIVE_PORT        the port block to ask for (a multiple of 10)
//   FYSO_LIVE_APP         the packaged executable; unset, the development Electron of this folder
//   FYSO_EXT_BIZ_SOURCE   the fyso-ext-biz checkout to install (its committed HEAD)
//   FYSO_SOURCE/FYSO_REF  the template to generate from (passed to the app)
//   FYSO_LIVE_CONFINE     off: unconfined project and no preflight (development Electron only)
//   FYSO_LIVE_PLACEHOLDER_ENGINE  1 on a runner only: a placeholder Pi sign-in (see placeholderEngine)
//
// Evidence: <FYSO_SMOKE_DIR>/evidence/biz-<platform>.json, .png files, the create log and the
// project's logs. Tokens never reach it: the grant is recorded by its fields' presence only.
import { runBizFlow } from "./biz-flow.ts";
import { fakeBizTarget } from "./fake-biz.ts";
import { required } from "./helpers.ts";

const header = "driver/live-biz.ts";
const dir = required("FYSO_SMOKE_DIR", header);
const port = required("FYSO_LIVE_PORT", header);
const extensionSource = required("FYSO_EXT_BIZ_SOURCE", header);
const biz = await fakeBizTarget(process.env.FYSO_LIVE_PLACEHOLDER_ENGINE === "1");
try {
  await runBizFlow({ dir, port, extensionSource, biz });
} finally {
  await biz.close();
}
