import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { currentStep, steps } from "../../src/renderer/onboarding.js";
import type { CreateView } from "../../src/shared/api.ts";

test("the CLI precedes the origin and details, with the installer controlling later steps", () => {
  const form = { kind: "form", folder: "", devSource: null, error: null } as const;
  assert.equal(currentStep(form, false, false), "cli");
  assert.equal(currentStep(form, false, true), "cli");
  assert.equal(currentStep(form, true, false), "origin");
  assert.equal(currentStep(form, true, true), "details");
  const partial: CreateView = {
    kind: "partial", phase: "workflow", name: "Test", folder: "test", reason: "failed",
    failedStep: null, message: null, checks: [], log: "install.log", canResume: false,
    bizIncomplete: false, busy: null, tail: [],
  };
  assert.equal(currentStep(partial, false, false), "install");
  for (const phase of ["registered", "doctor", "extension"] as const) {
    assert.equal(currentStep({ ...partial, phase }, false, false), "verify");
  }
  assert.equal(currentStep({ kind: "done", id: "id", name: "Test" }, false, false), "verify");
});

test("the wizard and its translated role preview follow the shipped template", async () => {
  const root = new URL("../../", import.meta.url);
  const html = await readFile(new URL("src/renderer/index.html", root), "utf8");
  const progress = html.split('id="wizard-steps"')[1]!.split("</ol>")[0]!;
  assert.deepEqual([...progress.matchAll(/data-i18n="wizard\.(\w+)"/g)].map(m => m[1]), steps);
  const source = await readFile(new URL("../../template/project/bots/team.yaml.jinja", root), "utf8");
  const names = [...source.matchAll(/^  - name: (.+)$/gm)].map(m => m[1]);
  for (const lang of ["es", "en"]) {
    const strings = JSON.parse(await readFile(new URL(`locales/${lang}.json`, root), "utf8"));
    const roles = [...html.matchAll(/<h4 data-i18n="(wizard\.\w+)"/g)].map(m => strings[m[1]!]);
    assert.deepEqual(roles, names);
  }
});
