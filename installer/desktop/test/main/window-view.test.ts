import assert from "node:assert/strict";
import { test } from "node:test";
import type { BizView } from "../../src/biz/flow.ts";
import { signInReturned, viewOnShow } from "../../src/main/window-view.ts";
import type { CreateView } from "../../src/shared/api.ts";

const idle: BizView = { kind: "idle" };
const signingIn: BizView = { kind: "signing-in", bizUrl: "https://fyso.biz", dev: false };
const organization: BizView = { kind: "organization", organization: "acme", organizationName: "Acme", admin: true, departments: [] };
const form: CreateView = { kind: "form", folder: "/f", devSource: null, error: null };
const running: CreateView = { kind: "running", name: "A", folder: null, stage: "preparing", stages: ["preparing"], startedAt: 0, cancelling: false, tail: [] };
const partial = (busy: "resuming" | null): CreateView => ({
  kind: "partial", name: "A", folder: "/f/a", reason: "failed", phase: "doctor", failedStep: null, message: null, checks: [], log: "/l", canResume: true, bizIncomplete: false, busy, tail: [],
});

test("the Dock, a second launch or the tray icon keep the screen when nothing is under way", () => {
  assert.equal(viewOnShow(undefined, idle, form), null);
  assert.equal(viewOnShow(undefined, idle, partial(null)), null, "an unfinished install is a notice on the list, not work in progress");
  assert.equal(viewOnShow(undefined, idle, { kind: "done", id: "e1", name: "A" }), null);
});

test("while signing in, choosing or installing, showing the window goes to that screen, never the list", () => {
  assert.equal(viewOnShow(undefined, signingIn, form), "new");
  assert.equal(viewOnShow(undefined, organization, form), "new");
  assert.equal(viewOnShow(undefined, idle, running), "new");
  assert.equal(viewOnShow(undefined, idle, partial("resuming")), "new");
});

test("the tray's explicit items still choose the view", () => {
  assert.equal(viewOnShow("list", signingIn, running), "list");
  assert.equal(viewOnShow("new", idle, form), "new");
});

test("the window comes to the front when the browser comes back from Fyso Business", () => {
  assert.equal(signInReturned(signingIn, { kind: "listing", bizUrl: "https://fyso.biz" }), true);
  assert.equal(signInReturned(signingIn, organization), true);
  assert.equal(signInReturned(signingIn, { kind: "failed", reason: "denied", message: null }), true);
  assert.equal(signInReturned(signingIn, { kind: "no-access", organization: null, message: null }), true);
});

test("not on a cancel, a timeout, or any change that is not the sign-in ending", () => {
  assert.equal(signInReturned(signingIn, idle), false);
  assert.equal(signInReturned(signingIn, { kind: "failed", reason: "timeout", message: null }), false);
  assert.equal(signInReturned({ kind: "listing", bizUrl: "https://fyso.biz" }, organization), false);
  assert.equal(signInReturned(idle, signingIn), false);
});
