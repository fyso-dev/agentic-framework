# Panel sign-in 403 in Firefox, right after the local login

Date: 2026-11-30.

## Report

An environment brought from Fyso Business (`biz_access_organization` set). The person opens the panel, signs in to the local web login (Tinyauth 5.2.0), and lands on `/api/ext/biz/profile/sign-in` with 403. A reload of the same URL shows "Ingresá con Fyso Biz". Reported twice in Zen (Firefox-based). The framework's checks drive Chromium only.

## Cause (measured)

After the local login, Tinyauth's `/continue` page sends the browser to the panel root. For a person without a Biz profile session the extension's policy answers `303 Location: /api/ext/biz/profile/sign-in`. Firefox sends that redirected navigation with `Sec-Fetch-Site: cross-site`, although every URL in the chain is on the same site. The gateway's `fyso_browser_guard` refuses `/api/*` with `Sec-Fetch-Site: cross-site` before authentication, so the answer is 403. Chromium sends `same-site` on the same hop. A reload is a fresh navigation with `same-site` or `none`, so it passes.

A stale `fyso_biz_profile` cookie from an earlier environment at the same address changes nothing: the same 403 in Firefox, the same 200 in Chromium.

The same label appears in the stock system Firefox 157.0.1 (snap), not only in Playwright's Firefox 159 build. A synthetic page on `auth.t-1.localhost` that navigates with `location.assign` to `panel.t-1.localhost/`, which answers 303 to `/api/x/sign-in`, gave `same-site` for the first hop and `cross-site` for the redirected one.

## Setup

- A disposable project generated from the framework worktree (Copier, `port_base` 11400, confinement on), web login installed, `mise run setup`, then fyso-ext-biz installed from the local checkout with `-d biz_url=http://127.0.0.1:11499 -d biz_access_organization=signin-org`. No Fyso Business: the sign-in page needs none.
- Caddy's JSON access log turned on for the `auth.` and `panel.` sites of that project only (uncommitted edit). The gateway tables below are what Caddy received. Caddy redacts cookie values; cookie names come from the browser side.
- Engines: Playwright 1.65.1 (`playwright-core`, the desktop app's pinned version) with its Firefox 159.0 and Chromium 159.0.8154.6, headless. The real Tinyauth login form, typed user and password, a real click.
- Script: [panel-signin-403-repro.mjs](panel-signin-403-repro.mjs). It exits 0 only when the page the login lands on answers 200, with no reload.

Rows for the login's own XHR calls and for the gateway's readiness probes (`GET /` 401 with no `Sec-Fetch-*` headers) are left out.

## Before the fix

Firefox 159.0, fresh profile. Final URL `/api/ext/biz/profile/sign-in`, status 403, blank page (Caddy's 403 has no body). Exit 1.

| # | Method | URL (host `*.signin-11400.localhost:11400`) | Status | Origin | Sec-Fetch-Site | Mode | Dest | Cookie names | Location |
|---|---|---|---|---|---|---|---|---|---|
| 1 | GET | `panel./` | 302 |  | none | navigate | document |  | `auth./login?login_for=app&redirect_uri=…panel…/` |
| 2 | GET | `auth./login?…` | 200 |  | none | navigate | document |  |  |
| 3 | POST | `auth./api/user/login` (fetch) | 200 | `http://auth.…` | same-origin | cors | empty |  |  |
| 4 | GET | `auth./continue?…` | 200 |  | same-origin | navigate | document | tinyauth-session-… |  |
| 5 | GET | `panel./` | 303 |  | same-site | navigate | document | tinyauth-session-… | `/api/ext/biz/profile/sign-in` |
| 6 | GET | `panel./api/ext/biz/profile/sign-in` | **403** |  | **cross-site** | navigate | document | tinyauth-session-… |  |

Reload of row 6 in the same tab: `same-site`, 200, "Sign in with Fyso Biz". The page's button then posts to `/api/ext/biz/profile/login` with `Origin: http://panel.…` and `same-origin`, and gets 502 because no Biz answers at `biz_url` (inferred from the setup; it is past the guard and the policy).

Chromium 159, fresh profile, same run: rows 1 to 5 identical; row 6 `same-site`, 200, "Ingresá con Fyso Biz". Exit 0.

Stale cookie variant (a random `fyso_biz_profile` value planted on the panel host): Firefox row 6 `cross-site` 403; Chromium row 6 `same-site` 200. The cookie names at rows 5 and 6 were `fyso_biz_profile,tinyauth-session-…`.

![Firefox before: blank 403](panel-signin-403-before-firefox.png)

## Fix

- Framework (`template/Caddyfile`): `GET /extensions/<ext>/sign-in` reaches the extension's `GET /profile/sign-in` on its private socket, after web authentication and the extension's authorization. The route mirrors the existing `/extensions/<ext>/oauth/callback`, which exists for the same reason. `framework/panel/access-api.json` goes to version 2 so a policy extension can tell the route exists. Contract: [extensions-contract.md](../../../docs/extensions-contract.md).
- fyso-ext-biz (`extensions/biz/project-policy.cjs`): the redirect for a person without a profile session goes to `/extensions/biz/sign-in` when the project's `framework/panel/access-api.json` says version 2 or later, read at redirect time; otherwise to the old API path. Both paths are allowed for GET without a session.

The guard itself is unchanged. The new route is GET only and serves a page with no side effects, `frame-ancestors 'none'` and one action: a same-origin form POST to `/api/ext/biz/profile/login`, which the guard still checks for origin and cross-site writes.

## Upgrade path, run on the same project

1. `framework/scripts/update.sh` with `REF=HEAD` (what the `fyso-update` workflow runs): `{"from":"v0.1.18-67-gd86b1a4","to":"v0.1.18-69-ge5d4e55","changed":true}`, Caddy restarted. Firefox still 403: the old extension still redirects to the API path.
2. Extension update to its HEAD in a clean worktree of the project (what `ext.sh apply update` does, with `--vcs-ref HEAD` for the local checkout), then `ext.sh apply recover biz`. Firefox still 403: `apply` restarts Caddy and the login, not the extension process, which kept the old policy in memory.
3. `mise run down && mise run up`. Then the runs below.

What an owner runs on an existing environment, stopped first (measured on this project unless marked):

1. `mise run down` (or stop it in the desktop app). While it runs, confinement leaves untracked files in the project and `mise run ext:update` refuses the tree as dirty; stopped, the tree is clean.
2. Framework: `SRC=<framework checkout> REF=<branch> mise exec -- framework/scripts/update.sh` while the fix is unreleased, or the `fyso-update` workflow with the same `SRC`/`REF` (the workflow path was not run). Measured: `{"from":"v0.1.18-69-ge5d4e55","to":"v0.1.18-70-g8b0f6aa","changed":true}`.
3. Extension: `mise run ext:update biz -- --defaults --vcs-ref <ref>` for a local checkout source (passes the dirty gate when stopped, measured), or the panel's extension update once a release carries the fix (`ext.sh apply update` takes Copier's newest tag for a non-catalog source, not a branch head).
4. `mise run up` (or start it in the desktop app). This restarts the extension process, which the update alone does not.

Fallback: re-create the environment from the desktop app with both fixes in its sources.

## After the fix

Firefox 159.0, fresh profile. Final URL `/extensions/biz/sign-in`, status 200, "Sign in with Fyso Biz", first try, no reload. Exit 0.

| # | Method | URL | Status | Origin | Sec-Fetch-Site | Mode | Dest | Location |
|---|---|---|---|---|---|---|---|---|
| 5 | GET | `panel./` | 303 |  | same-site | navigate | document | `/extensions/biz/sign-in` |
| 6 | GET | `panel./extensions/biz/sign-in` | 200 |  | cross-site | navigate | document |  |
| 7 | POST | `panel./api/ext/biz/profile/login` (button) | 502 | `http://panel.…` | same-origin | navigate | document |  |

Rows 1 to 4 are as before. Firefox still labels row 6 `cross-site`; the page is now outside the `/api/*` rule.

| Engine | Variant | Final URL | Status | Button POST |
|---|---|---|---|---|
| Firefox 159.0 | fresh | `/extensions/biz/sign-in` | 200 | 502, same-origin `Origin` |
| Firefox 159.0 | stale `fyso_biz_profile` | `/extensions/biz/sign-in` | 200 | 502, same-origin `Origin` |
| Chromium 159 | fresh | `/extensions/biz/sign-in` | 200 (`same-site`) | 502, same-origin `Origin` |
| Chromium 159 | stale `fyso_biz_profile` | `/extensions/biz/sign-in` | 200 (`same-site`) | 502, same-origin `Origin` |

![Firefox after: the sign-in page](panel-signin-403-after-firefox.png)

## The guard still refuses what it refused (live gateway, with a valid web session)

| Request | Status |
|---|---|
| GET `/extensions/biz/sign-in`, `Sec-Fetch-Site: cross-site`, navigate | 200 |
| GET `/api/ext/biz/profile/sign-in`, cross-site, navigate | 403 |
| GET `/api/ext/biz/status`, cross-site, cors | 403 |
| POST `/api/ext/biz/profile/login`, cross-site | 403 |
| POST `/extensions/biz/sign-in`, cross-site | 403 |
| GET `/extensions/biz/sign-in`, `Origin: https://foreign.invalid` | 403 |
| GET `/extensions/biz/oauth/callback?state=x&code=y`, cross-site, navigate | 400 (reaches the extension, which refuses an unknown state) |
| GET `/extensions/biz/sign-in` without a web session | 401 |

The sign-in answer carries `Content-Security-Policy: … frame-ancestors 'none'`.

## Tests

- Framework `tests/test_web_auth_http.py` (real Caddy 2.11.9 and Tinyauth 5.2.0, port base 11500, Biz extension from the disposable project): the new test failed before the route (404) and passes after, in the HTTP and HTTPS classes. Module: 47 run, 2 failures in `BizPolicyGateway` (`test_biz_policy_gateway_revocation_for_two_profiles`, `test_biz_feedback_revocation_blocks_submission`). The same 2 fail on the base framework commit, and on this branch with the extension before its fix.
- Framework `node --test tests/*.test.cjs`: 366 tests, 39 failing, the identical set on the base commit.
- Framework `python3 -m unittest discover -s tests`: 170 run, 8 failures and 1 error in `test_linux_headers`, `test_extension_relative_source` and `test_owner_extensions`, the same on the base commit.
- fyso-ext-biz `mise run test`: 509 pass, 0 fail (exit 0). The new policy test failed before the change.

## Not verified

- Zen itself and Safari. Zen is built on Firefox, and stock Firefox 157 labels the hop the same way, so Zen is expected to match (inferred).
- The report showed the words "403 Forbidden"; Caddy's 403 has no body and Playwright's Firefox renders a blank page. What Zen shows for a bodiless 403 was not captured (two headless screenshot attempts with the snap Firefox produced no file).
- The full Biz round trip after the sign-in page (no Fyso Business in this run). The OAuth return path is unchanged and still reaches the extension.
