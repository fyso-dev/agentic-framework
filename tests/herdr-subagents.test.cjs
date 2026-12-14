// Sub-agents of the focused agent in the Fyso layout (docs/herdr-shell.md#sub-agents-in-the-parents-layout):
// the pure helpers main.js uses, the layout block and the strings. Herdr's `terminals()` and `hc(args)`
// are replaced by fixtures shaped like the answers of an isolated herdr-core 0.1.23 (`hc ls --all --json`,
// `hc get --json`, `hc read --json`). The view's rendering and Herdr's own behaviour are not covered here.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const { pathToFileURL } = require("node:url");

const root = path.join(__dirname, "..", "installer", "herdr");
const modDir = path.join(root, "mods", "fyso");
const load = () => import(pathToFileURL(path.join(modDir, "lib.js")).href);

// A parent agent t1 with a working child t2, a pane-less shell child t3, a finished child t5, a remote
// child vps/t9 of a remote parent, and a child of another parent (t4 under t8).
const terminals = () => [
  { address: "t1", name: "", program: { name: "Claude Code" }, state: "live", status: "working" },
  { address: "t2", parent: "t1", name: "review", state: "live", status: "working" },
  { address: "t3", parent: "t1", name: "", template: null, program: { name: "zsh" }, state: "live", status: null },
  { address: "t5", parent: "t1", name: "build", state: "finished", status: null, exit_code: 0 },
  { address: "t4", parent: "t8", name: "elsewhere", state: "live", status: "working" },
  { address: "vps/t7", name: "remote-lead", state: "live", status: "idle" },
  { address: "vps/t9", parent: "vps/t7", name: "remote-kid", state: "live", status: "blocked" },
];

const ok = (value) => ({ code: 0, stdout: JSON.stringify(value), stderr: "" });
const notFound = (name) => ({ code: 3, stdout: "", stderr: JSON.stringify({ error: { kind: "not_found", message: `no terminal "${name}"`, hint: "see `hc ls --all`" } }) });

test("the focused parent: a terminal.show replacement wins over the focused terminal", async () => {
  const { subagentParent } = await load();
  assert.equal(subagentParent(null), null);
  assert.equal(subagentParent({ terminal: null, pane: "p1" }), null);
  assert.equal(subagentParent({ terminal: "t1", shown: null }), "t1");
  assert.equal(subagentParent({ terminal: "t1", shown: "t6" }), "t6");
});

test("no sub-agents: no parent, a childless parent and a mod pane give an empty list", async () => {
  const { subagentsOf } = await load();
  assert.deepEqual(subagentsOf(terminals(), null), []);
  assert.deepEqual(subagentsOf(terminals(), "t2"), []);
  assert.deepEqual(subagentsOf([], "t1"), []);
  assert.deepEqual(subagentsOf(undefined, "t1"), []);
});

test("several direct children, in Herdr's order, never another parent's or a grandchild", async () => {
  const { subagentsOf } = await load();
  const list = [...terminals(), { address: "t6", parent: "t2", name: "grandchild", state: "live" }];
  const kids = subagentsOf(list, "t1");
  assert.deepEqual(kids.map((k) => k.address), ["t2", "t3", "t5"]);
  assert.ok(!kids.some((k) => k.address === "t4" || k.address === "t6"));
  assert.deepEqual(subagentsOf(list, "t8").map((k) => k.name), ["elsewhere"]);
  // A terminal never lists itself as its own child.
  assert.deepEqual(subagentsOf([{ address: "t1", parent: "t1" }], "t1"), []);
});

test("a pane-less child shows with its program name and a running state", async () => {
  const { subagentsOf, subagentState } = await load();
  const shell = subagentsOf(terminals(), "t1").find((k) => k.address === "t3");
  assert.equal(shell.name, "zsh");
  assert.equal(shell.machine, null);
  assert.equal(subagentState(shell), "running");
});

test("a remote child: machine-qualified addresses, its machine shown", async () => {
  const { subagentsOf, subagentState, terminalMachine } = await load();
  const [kid] = subagentsOf(terminals(), "vps/t7");
  assert.deepEqual([kid.address, kid.name, kid.machine, subagentState(kid)], ["vps/t9", "remote-kid", "vps", "blocked"]);
  assert.equal(terminalMachine("t9"), null);
  assert.equal(terminalMachine("mac-mini/t2b"), "mac-mini");
  // A bare id is this computer's t9, not the remote one.
  assert.deepEqual(subagentsOf(terminals(), "t7"), []);
});

test("state words: agent reports, finished with and without an error code, removed", async () => {
  const { subagentState } = await load();
  const live = (status) => subagentState({ state: "live", status });
  assert.deepEqual(["working", "blocked", "done", "idle", "error", null, "odd"].map(live),
    ["working", "blocked", "done", "idle", "error", "running", "running"]);
  assert.equal(subagentState({ state: "finished", exitCode: 0 }), "finished");
  assert.equal(subagentState({ state: "finished", exitCode: null }), "finished");
  assert.equal(subagentState({ state: "finished", exitCode: 2 }), "failed");
  assert.equal(subagentState({ state: "removed" }), "removed");
});

test("finished but listed stays as finished; a finished child drops its agent status", async () => {
  const { subagentsOf, subagentState } = await load();
  const done = subagentsOf(terminals(), "t1").find((k) => k.address === "t5");
  assert.deepEqual([done.state, done.status, done.exitCode, subagentState(done)], ["finished", null, 0, "finished"]);
});

test("hc get tells finished from removed for a child that left terminals()", async () => {
  const { goneState } = await load();
  assert.deepEqual(goneState(ok({ address: "t5", state: "finished", exit_code: 1, parent: "t1" })), { state: "finished", exitCode: 1 });
  assert.deepEqual(goneState(notFound("t5")), { state: "removed" });
  assert.deepEqual(goneState({ code: 1, stdout: "", stderr: "ssh: connect to host vps: timed out" }), { state: "unknown" });
  assert.deepEqual(goneState(null), { state: "unknown" });
});

test("hc read: the last screen lines, trailing blanks trimmed, plain text accepted, redacted", async () => {
  const { readLines } = await load();
  const text = ["one", "two", "Authorization: Bearer abc.def", "token=xyz  ", "", ""].join("\n");
  assert.deepEqual(readLines(ok({ complete: true, how: "screen", text })),
    { lines: ["one", "two", "Authorization: Bearer [redacted]", "token=[redacted]"] });
  assert.deepEqual(readLines({ code: 0, stdout: "a\nb\nc\n", stderr: "" }, 2), { lines: ["b", "c"] });
  assert.deepEqual(readLines({ code: 0, stdout: "\u001b[31mred\u001b[0m", stderr: "" }), { lines: ["red"] });
  assert.deepEqual(readLines(ok({ text: "" })), { lines: [] });
  assert.deepEqual(readLines(notFound("t2")), { error: "removed" });
  assert.deepEqual(readLines({ code: 1, stdout: "", stderr: "unreachable" }), { error: "unreadable" });
  assert.deepEqual(readLines(null), { error: "unreadable" });
});

test("hc screen reads redact when the native runtime prohibits dynamic code generation", () => {
  const source = `
    import { readLines } from ${JSON.stringify(pathToFileURL(path.join(modDir, "lib.js")).href)};
    const stdout = JSON.stringify({ text: "provider ready\\nAuthorization: Bearer synthetic.fixture.secret" });
    console.log(JSON.stringify(readLines({ code: 0, stdout })));
  `;
  const output = execFileSync(process.execPath, ["--disallow-code-generation-from-strings", "--input-type=module", "-e", source], { encoding: "utf8" });
  assert.deepEqual(JSON.parse(output), { lines: ["provider ready", "Authorization: Bearer [redacted]"] });
});

test("redaction errors withhold the original value", async () => {
  const { redactText } = await load();
  const value = { toString() { throw Error("Synthetic conversion failure"); } };
  assert.equal(redactText(value), null);
});

// A fake `hc(args)`: answers from a table, records calls, can hold a call until released.
function fakeHc(answers) {
  const calls = [];
  const held = [];
  const hc = (args) => {
    calls.push(args.join(" "));
    const answer = answers[args.join(" ")];
    if (answer === "hold") return new Promise((resolve) => held.push(resolve));
    if (answer === "reject") return Promise.reject(new Error("cannot start"));
    return Promise.resolve(answer ?? notFound(args[1]));
  };
  return { hc, calls, release: (value) => held.splice(0).forEach((resolve) => resolve(value)) };
}

test("a read round reads live children and a finished one once, then leaves it", async () => {
  const { subagentRecord, followParent, readRound, readKey } = await load();
  const record = subagentRecord();
  assert.equal(followParent(record, "t1"), true);
  const fake = fakeHc({
    "read t2 --json": ok({ text: "reviewing\nsrc/x.js" }),
    "read t3 --json": ok({ text: "$ " }),
    "read t5 --json": ok({ text: "built" }),
  });
  assert.equal(await readRound(record, "t1", record.generation, terminals(), fake.hc), true);
  assert.deepEqual(record.reads.get(readKey("t1", "t2")), { lines: ["reviewing", "src/x.js"], final: false });
  assert.deepEqual(record.reads.get(readKey("t1", "t5")), { lines: ["built"], final: true });
  fake.calls.length = 0;
  await readRound(record, "t1", record.generation, terminals(), fake.hc);
  assert.deepEqual(fake.calls, ["read t2 --json", "read t3 --json"]);
  // Reads only ask for the screen (no --lines history), which sends no input to the program.
  assert.ok(fake.calls.every((call) => !call.includes("--lines")));
});

test("a child that leaves Herdr's list: finished stays, removed goes, unknown is asked again", async () => {
  const { subagentRecord, followParent, readRound, shownSubagents } = await load();
  const record = subagentRecord();
  followParent(record, "t1");
  const fake = fakeHc({ "read t2 --json": ok({ text: "x" }), "read t3 --json": ok({ text: "y" }), "read t5 --json": ok({ text: "z" }) });
  await readRound(record, "t1", record.generation, terminals(), fake.hc);
  // t2 finished and Herdr stopped listing it; t3 was removed (hc rm); t5 is unreachable for now.
  const later = terminals().filter((t) => !["t2", "t3", "t5"].includes(t.address));
  const answers = fakeHc({
    "get t2 --json": ok({ address: "t2", state: "finished", exit_code: 0 }),
    "get t3 --json": notFound("t3"),
    "get t5 --json": { code: 1, stdout: "", stderr: "unreachable" },
    "read t2 --json": ok({ text: "final" }),
  });
  await readRound(record, "t1", record.generation, later, answers.hc);
  const shown = shownSubagents(record, later, "t1");
  assert.deepEqual(shown.map((k) => [k.address, k.state]), [["t2", "finished"]]);
  assert.equal(record.gone.get("t3").state, "removed");
  assert.equal(record.gone.has("t5"), false);
  answers.calls.length = 0;
  await readRound(record, "t1", record.generation, later, answers.hc);
  // t5 is asked again; the finished t2 keeps being checked so an hc rm removes its card; t3 is done.
  assert.deepEqual(answers.calls, ["get t2 --json", "get t5 --json"]);
});

test("a child that finishes and leaves the list before the first round keeps its final card", async () => {
  const { subagentRecord, followParent, readRound, shownSubagents, subagentState } = await load();
  const record = subagentRecord();
  followParent(record, "t1");
  // The view shows t2 (status bar or render) before any read round ran.
  assert.ok(shownSubagents(record, terminals(), "t1").some((k) => k.address === "t2"));
  const later = terminals().filter((t) => t.address !== "t2");
  const fake = fakeHc({
    "get t2 --json": ok({ address: "t2", state: "finished", exit_code: 2 }),
    "read t2 --json": ok({ text: "failed" }),
    "read t3 --json": ok({ text: "$ " }),
    "read t5 --json": ok({ text: "built" }),
  });
  await readRound(record, "t1", record.generation, later, fake.hc);
  assert.ok(fake.calls.includes("get t2 --json"));
  const t2 = shownSubagents(record, later, "t1").find((k) => k.address === "t2");
  assert.deepEqual([t2.state, t2.exitCode, subagentState(t2)], ["finished", 2, "failed"]);
  assert.deepEqual(record.reads.get("t1\nt2"), { lines: ["failed"], final: true });
});

test("a finished card goes once hc rm removes it after its last read", async () => {
  const { subagentRecord, followParent, readRound, shownSubagents } = await load();
  const record = subagentRecord();
  followParent(record, "t1");
  await readRound(record, "t1", record.generation, terminals(), fakeHc({ "read t2 --json": ok({ text: "x" }) }).hc);
  const later = terminals().filter((t) => t.address !== "t2");
  await readRound(record, "t1", record.generation, later,
    fakeHc({ "get t2 --json": ok({ address: "t2", state: "finished", exit_code: 0 }), "read t2 --json": ok({ text: "last" }) }).hc);
  assert.ok(shownSubagents(record, later, "t1").some((k) => k.address === "t2"));
  // An unreachable answer keeps the card; not_found removes it.
  await readRound(record, "t1", record.generation, later, fakeHc({ "get t2 --json": { code: 1, stdout: "", stderr: "timeout" } }).hc);
  assert.ok(shownSubagents(record, later, "t1").some((k) => k.address === "t2"));
  const gone = fakeHc({});
  await readRound(record, "t1", record.generation, later, gone.hc);
  assert.ok(gone.calls.includes("get t2 --json"));
  assert.equal(shownSubagents(record, later, "t1").some((k) => k.address === "t2"), false);
  // Removed is final: it is not asked about again.
  const after = fakeHc({});
  await readRound(record, "t1", record.generation, later, after.hc);
  assert.equal(after.calls.includes("get t2 --json"), false);
});

test("a listed child the core no longer knows is shown as removed no more", async () => {
  const { subagentRecord, followParent, readRound, shownSubagents } = await load();
  const record = subagentRecord();
  followParent(record, "t1");
  const fake = fakeHc({ "read t2 --json": notFound("t2"), "read t3 --json": ok({ text: "" }), "read t5 --json": "reject" });
  await readRound(record, "t1", record.generation, terminals(), fake.hc);
  assert.deepEqual(shownSubagents(record, terminals(), "t1").map((k) => k.address), ["t3", "t5"]);
  // A finished child whose final read failed is read again in a later round.
  assert.deepEqual(record.reads.get("t1\nt5"), { error: "unreadable", final: false });
});

test("more than max children: bounded batches that rotate, so child 9+ gets output", async () => {
  const { subagentRecord, followParent, readRound, readKey } = await load();
  const many = [{ address: "t1", state: "live" }];
  for (let i = 2; i <= 12; i++) many.push({ address: `t${i}`, parent: "t1", name: `c${i}`, state: "live", status: "working" });
  many.push({ address: "t13", parent: "t1", name: "done", state: "finished", exit_code: 0 });
  const answers = {};
  for (const t of many.slice(1)) answers[`read ${t.address} --json`] = ok({ text: t.address });
  const fake = fakeHc(answers);
  const record = subagentRecord();
  followParent(record, "t1");
  const rounds = [];
  for (let r = 0; r < 3; r++) {
    fake.calls.length = 0;
    await readRound(record, "t1", record.generation, many, fake.hc, 8);
    rounds.push(fake.calls.map((c) => c.split(" ")[1]));
  }
  assert.ok(rounds.every((calls) => calls.length === 8));
  assert.deepEqual(rounds[0], ["t2", "t3", "t4", "t5", "t6", "t7", "t8", "t9"]);
  // The ones left out go first next round (the finished one is read once, then left).
  assert.deepEqual(rounds[1], ["t10", "t11", "t12", "t13", "t2", "t3", "t4", "t5"]);
  // Then the least recently read (t6-t9), and ties in Herdr's order.
  assert.deepEqual(rounds[2], ["t6", "t7", "t8", "t9", "t2", "t3", "t4", "t5"]);
  for (const t of many.slice(1)) assert.deepEqual(record.reads.get(readKey("t1", t.address)).lines, [t.address]);
});

test("missing-child checks are bounded and rotate too", async () => {
  const { subagentRecord, followParent, readRound } = await load();
  const kids = [];
  for (let i = 2; i <= 5; i++) kids.push({ address: `vps/t${i}`, parent: "vps/t1", name: `c${i}`, state: "live" });
  const fake = fakeHc(Object.fromEntries(kids.map((k) => [`read ${k.address} --json`, ok({ text: "x" })])));
  const record = subagentRecord();
  followParent(record, "vps/t1");
  await readRound(record, "vps/t1", record.generation, kids, fake.hc, 2);
  const gets = [];
  for (let r = 0; r < 2; r++) {
    // All four left the list; the machine does not answer (unknown), so each is asked again later.
    const slow = fakeHc(Object.fromEntries(kids.map((k) => [`get ${k.address} --json`, { code: 1, stdout: "", stderr: "timeout" }])));
    await readRound(record, "vps/t1", record.generation, [], slow.hc, 2);
    gets.push(slow.calls);
  }
  // Machine-qualified addresses, two per round, the other two next round.
  assert.deepEqual(gets, [["get vps/t2 --json", "get vps/t3 --json"], ["get vps/t4 --json", "get vps/t5 --json"]]);
});

test("a timed-out remote read does not hold the others; the last good screen stays", async () => {
  const { subagentRecord, followParent, readRound, readKey } = await load();
  const kids = [
    { address: "vps/t2", parent: "t1", name: "remote", state: "live" },
    { address: "t3", parent: "t1", name: "local", state: "live" },
  ];
  const record = subagentRecord();
  followParent(record, "t1");
  await readRound(record, "t1", record.generation, kids, fakeHc({ "read vps/t2 --json": ok({ text: "before" }), "read t3 --json": ok({ text: "a" }) }).hc);
  // exec's timeout ends the stalled call with a failure (rejected or non-zero), never a hang.
  await readRound(record, "t1", record.generation, kids, fakeHc({ "read vps/t2 --json": "reject", "read t3 --json": ok({ text: "b" }) }).hc);
  assert.deepEqual(record.reads.get(readKey("t1", "vps/t2")), { lines: ["before"], final: false });
  assert.deepEqual(record.reads.get(readKey("t1", "t3")), { lines: ["b"], final: false });
  // The child finishes and its final read fails: the last screen stays and it is read again later.
  const done = [{ ...kids[0], state: "finished", exit_code: 0 }, kids[1]];
  await readRound(record, "t1", record.generation, done, fakeHc({ "read vps/t2 --json": { code: 1, stdout: "", stderr: "timeout" }, "read t3 --json": ok({ text: "c" }) }).hc);
  assert.deepEqual(record.reads.get(readKey("t1", "vps/t2")), { lines: ["before"], final: false });
  await readRound(record, "t1", record.generation, done, fakeHc({ "read vps/t2 --json": ok({ text: "final" }), "read t3 --json": ok({ text: "d" }) }).hc);
  assert.deepEqual(record.reads.get(readKey("t1", "vps/t2")), { lines: ["final"], final: true });
});

test("main.js gives every sub-agent hc call a short exec timeout", () => {
  const main = fs.readFileSync(path.join(modDir, "main.js"), "utf8");
  const ms = Number(/const SUBAGENT_HC_TIMEOUT_MS = (\d+);/.exec(main)?.[1]);
  assert.ok(ms > 0 && ms <= 5000);
  assert.match(main, /exec\("hc", args, \{ timeout: SUBAGENT_HC_TIMEOUT_MS \}\)/);
  assert.match(main, /readRound\(subagentMemory, parent, generation, terminals\(\), subagentHc, SUBAGENT_READS\)/);
});

test("switching parents: a late answer for the old parent is dropped and nothing of it shows", async () => {
  const { subagentRecord, followParent, readRound, readKey, shownSubagents } = await load();
  const record = subagentRecord();
  followParent(record, "t1");
  const fake = fakeHc({ "read t2 --json": "hold", "read t3 --json": "hold", "read t5 --json": "hold" });
  const pending = readRound(record, "t1", record.generation, terminals(), fake.hc);
  // The person focuses another agent while the reads are in flight.
  assert.equal(followParent(record, "t8"), true);
  fake.release(ok({ text: "t1 output" }));
  assert.equal(await pending, false);
  assert.equal(record.reads.size, 0);
  assert.equal(record.reads.has(readKey("t1", "t2")), false);
  assert.deepEqual(shownSubagents(record, terminals(), "t8").map((k) => k.name), ["elsewhere"]);
  // Going back to t1 starts from nothing too: no memory carried over from the first visit.
  assert.equal(followParent(record, "t1"), true);
  assert.equal(record.reads.size + record.seen.size + record.gone.size, 0);
  assert.equal(followParent(record, "t1"), false);
});

test("the view ignores another parent's memory, even before the read loop catches up", async () => {
  const { subagentRecord, followParent, shownSubagents, readKey } = await load();
  const record = subagentRecord();
  followParent(record, "t1");
  record.gone.set("t2", { parent: "t1", state: "removed" });
  record.reads.set(readKey("t1", "t2"), { lines: ["secret of t1"] });
  // Focus moved to t8 but the record still belongs to t1.
  assert.deepEqual(shownSubagents(record, terminals(), "t8").map((k) => k.address), ["t4"]);
  assert.notEqual(readKey("t8", "t2"), readKey("t1", "t2"));
  assert.equal(record.reads.get(readKey("t8", "t4")), undefined);
});

test("the layout block: hidden by default, below the active tab, the fyso mod's subagents part", async () => {
  const { layoutNode, SUBAGENTS_NODE } = await load();
  const layout = JSON.parse(fs.readFileSync(path.join(root, "layouts", "fyso.json"), "utf8"));
  const block = layoutNode(layout, SUBAGENTS_NODE);
  assert.equal(block.type, "block");
  assert.equal(block.hidden, true);
  assert.deepEqual(block.content, { mod: "fyso", props: { part: "subagents" } });
  const work = layoutNode(layout, "work");
  assert.deepEqual(work.children.map((c) => c.id), ["tabs", "main", SUBAGENTS_NODE]);
  // Everything that was there before is unchanged: the active tab block keeps its content.
  assert.deepEqual(layoutNode(layout, "main").content.tab, "active");
  assert.equal(layoutNode({ id: "x", children: [] }, SUBAGENTS_NODE), null);
});

test("the block is shown with children and hidden without, one request at a time", async () => {
  const { visibilityCommand } = await load();
  assert.equal(visibilityCommand(null, true, null, 0), null);
  assert.equal(visibilityCommand({ hidden: true }, false, null, 0), null);
  assert.equal(visibilityCommand({ hidden: false }, true, null, 0), null);
  assert.equal(visibilityCommand({}, true, null, 0), null);
  assert.equal(visibilityCommand({ hidden: true }, true, null, 0), "layout.show");
  assert.equal(visibilityCommand({ hidden: false }, false, null, 0), "layout.hide");
  // Not repeated while Herdr applies it, repeated after the retry window, and a change of mind goes at once.
  assert.equal(visibilityCommand({ hidden: true }, true, { want: true, at: 1000 }, 2000), null);
  assert.equal(visibilityCommand({ hidden: true }, true, { want: true, at: 1000 }, 4500), "layout.show");
  assert.equal(visibilityCommand({ hidden: false }, false, { want: true, at: 1000 }, 1200), "layout.hide");
});

test("every state word and view string exists in Spanish and English", async () => {
  const strings = (lang) => JSON.parse(fs.readFileSync(path.join(modDir, "locales", `${lang}.json`), "utf8"));
  const es = strings("es");
  const en = strings("en");
  assert.deepEqual(Object.keys(es).sort(), Object.keys(en).sort());
  const words = ["working", "blocked", "done", "idle", "error", "running", "finished", "failed", "removed"];
  const keys = ["title", "of", "readOnly", "reading", "unreadable", "noOutput", ...words.map((w) => `state.${w}`)];
  for (const key of keys) {
    assert.ok(es[`subagents.${key}`], `es subagents.${key}`);
    assert.ok(en[`subagents.${key}`], `en subagents.${key}`);
  }
  assert.match(es["subagents.state.failed"], /\{code\}/);
  assert.match(en["subagents.state.failed"], /\{code\}/);
});

test("the view is read-only: no control in the card, no keyboard or terminal command in the part", () => {
  const main = fs.readFileSync(path.join(modDir, "main.js"), "utf8");
  const ui = fs.readFileSync(path.join(modDir, "ui.js"), "utf8");
  const part = main.slice(main.indexOf("followSubagentsBlock(cx) {"), main.indexOf("usageLabel(metric) {"));
  const card = ui.slice(ui.indexOf("export function subagentCard"));
  assert.ok(part.length > 0 && card.length > 0);
  for (const forbidden of ["focus(", "pane.focus", "agent.focus", "terminal.", "\"send\"", "\"keys\"", "\"kill\"", "on_click"]) {
    assert.ok(!part.includes(forbidden), `part uses ${forbidden}`);
    assert.ok(!card.includes(forbidden), `card uses ${forbidden}`);
  }
  // The only layout commands are show and hide of its own block.
  assert.deepEqual([...part.matchAll(/run\(([^,]+),/g)].map((m) => m[1]), ["command"]);
});
