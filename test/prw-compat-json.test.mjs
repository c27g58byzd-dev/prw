// Compatibility hardening tests: BOM/CRLF/whitespace/unknown fields/missing optional fields/legacy blocks,
// corrupt data kept visible with warnings (never silent skip), strict write/security paths unchanged.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { parseJsonText, readJsonFileCompat, stripJsonText } from "../lib/prw-json-compat.mjs";
import {
  normalizeStatusForRead, readStatus, readLog, readLogWithDiagnostics, summarize,
} from "../lib/prw-progress.mjs";
import {
  listTaskProjects, readTaskProject, readExecutionPlan, readExecutionPlanWithDiagnostics, setFreePrw, safeTaskId,
} from "../lib/prw-progress-api.mjs";
import {
  readAutoAdvanceState, writeAutoAdvanceEnabled, readAutoAdvanceRuntime, patchAutoAdvanceRuntime,
  readBoundTasks, readLedger, readWatchdogLog,
} from "../lib/prw-auto-advance.mjs";
import { readSeatsConfig, readRoundtableLog, seatsView, writeSeatsConfigAtomic, DEFAULT_SEAT_IDS } from "../lib/prw-roundtable-seats.mjs";
import { TERMS_VERSION, TERMS_HASH } from "../lib/prw-terms.mjs";
import { acceptConsent } from "../lib/prw-consent.mjs";

const sha = (file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const BOM = "\uFEFF";
function tmpDir(prefix) { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)); }
function makeTask(ws, id, statusRaw) {
  const dir = path.join(ws, ".dsh", "tasks", id);
  fs.mkdirSync(dir, { recursive: true });
  if (statusRaw !== undefined) fs.writeFileSync(path.join(dir, "status.json"), statusRaw, "utf8");
  return dir;
}
const validStatus = (over = {}) => ({ title: "Demo", stage: "prw", percent: 30, updated: "2026-12-29T20:00:00+08:00", ...over });

test("parseJsonText: tolerates BOM/CRLF/surrounding whitespace; errors are sanitized without raw content", () => {
  assert.equal(stripJsonText(BOM + "\r\n  {\"a\":1}\r\n\t "), "{\"a\":1}");
  const ok = parseJsonText(BOM + "\r\n\t" + JSON.stringify({ a: 1, text: "line1\r\nline2" }) + "\r\n ");
  assert.equal(ok.ok, true); assert.equal(ok.value.a, 1); assert.equal(ok.value.text, "line1\r\nline2");
  const empty = parseJsonText(BOM + "  \r\n "); assert.equal(empty.ok, false);
  const bad = parseJsonText(BOM + "{\"secret-marker-xyz\": broken"); assert.equal(bad.ok, false);
  assert.ok(!bad.error.includes("secret-marker-xyz"), "parse error never echoes raw content");
  const missing = readJsonFileCompat(path.join(tmpDir("prw-compat-"), "none.json"));
  assert.equal(missing.ok, false); assert.equal(missing.missing, true);
});

test("status/list/task: BOM + CRLF + surrounding whitespace parse cleanly; unknown extra fields ignored/kept; normal new format has no warnings", () => {
  const ws = tmpDir("prw-compat-ws-");
  const dir = makeTask(ws, "bom-task", BOM + JSON.stringify(validStatus({ futureField: { x: 1 }, blocks: [{ id: "A", state: "running", percent: 30, owner: "PM" }] })) + "\r\n\r\n  ");
  fs.writeFileSync(path.join(dir, "execution-plan.json"), BOM + JSON.stringify({ schemaVersion: 1, updated: "x", items: [{ id: "p1", title: "Phase", status: "running", pct: 10, children: [] }], extraTop: true }) + "\r\n", "utf8");
  const list = listTaskProjects(ws);
  assert.equal(list.length, 1); assert.equal(list[0].id, "bom-task"); assert.equal(list[0].title, "Demo"); assert.equal(list[0].percent, 30);
  assert.deepEqual(list[0].warnings, []); assert.equal(list[0].degraded, false);
  const p = readTaskProject(ws, "bom-task");
  assert.equal(p.status.stage, "prw"); assert.equal(p.status.futureField.x, 1); assert.equal(p.status.blocks[0].owner, "PM");
  assert.deepEqual(p.warnings, []); assert.equal(p.degraded, false);
  assert.equal(p.execution.extraTop, true); assert.equal(p.execution.items[0].id, "p1");
  assert.equal(readExecutionPlan(dir).schemaVersion, 1);
});

test("status: missing optional fields degrade with warnings; legacy blocks still display; file is never rewritten by reads", () => {
  const ws = tmpDir("prw-compat-ws-");
  const raw = JSON.stringify({
    blocks: [{ id: "A", state: "running", percent: 10, owner: "PM" }, { id: "B", state: "done", percent: 100 }, "bad-block", { id: "C", state: 7, percent: "x" }],
    freePrw: "yes", goal: 123, plan: { title: "P", deliverables: ["ok", 5], inScope: "nope" }, legacyOnly: true, schemaVersion: 0,
  });
  const dir = makeTask(ws, "legacy-1", BOM + raw + "\r\n");
  const file = path.join(dir, "status.json");
  const before = sha(file);
  const list = listTaskProjects(ws);
  assert.equal(list.length, 1, "task is not skipped");
  assert.equal(list[0].title, "legacy-1"); assert.equal(list[0].stage, "unknown"); assert.equal(list[0].percent, 0);
  assert.equal(list[0].degraded, true);
  const wtxt = list[0].warnings.join(" | ");
  for (const k of ["title", "stage", "percent", "freePrw", "blocks[2]", "blocks[3].state", "blocks[3].percent", "goal", "plan.deliverables", "plan.inScope"]) assert.ok(wtxt.includes(k), k + " warning: " + wtxt);
  const p = readTaskProject(ws, "legacy-1");
  assert.equal(p.status.percent, 0); assert.equal("freePrw" in p.status, false);
  assert.equal(p.status.blocks.length, 3); assert.equal(p.status.blocks[0].id, "A"); assert.equal(p.status.blocks[0].state, "running");
  assert.equal(p.status.blocks[1].percent, 100); assert.equal(p.status.blocks[2].state, "unknown");
  assert.deepEqual(p.status.plan.deliverables, ["ok"]); assert.equal("inScope" in p.status.plan, false);
  assert.equal(p.status.legacyOnly, true, "unknown/legacy extra fields kept");
  assert.match(p.warnings.join("；"), /不代表真实进度/);
  assert.equal(sha(file), before, "reads never rewrite status.json");
});

test("corrupt/non-object status.json never silently vanishes: task listed + detail degraded with sanitized warning, valid siblings intact", () => {
  const ws = tmpDir("prw-compat-ws-");
  makeTask(ws, "good-1", JSON.stringify(validStatus({ title: "Good" })));
  const badDir = makeTask(ws, "broken-1", BOM + "{\"secret-marker-xyz\": not-json");
  const arrDir = makeTask(ws, "array-1", BOM + "[1,2,3]");
  const before = sha(path.join(badDir, "status.json"));
  const list = listTaskProjects(ws);
  assert.deepEqual(list.map(t => t.id).sort(), ["array-1", "broken-1", "good-1"]);
  const broken = list.find(t => t.id === "broken-1");
  assert.equal(broken.title, "broken-1"); assert.equal(broken.stage, "unknown"); assert.equal(broken.percent, 0); assert.equal(broken.degraded, true);
  assert.match(broken.warnings.join("；"), /status\.json 无法解析/);
  assert.ok(!broken.warnings.join("；").includes("secret-marker-xyz"), "warnings do not echo raw file content");
  const arr = list.find(t => t.id === "array-1");
  assert.equal(arr.degraded, true); assert.match(arr.warnings.join("；"), /不是 JSON 对象/);
  const p = readTaskProject(ws, "broken-1");
  assert.equal(p.status.title, "broken-1"); assert.equal(p.degraded, true); assert.match(p.warnings.join("；"), /无法解析|降级/);
  assert.equal(sha(path.join(badDir, "status.json")), before);
  assert.equal(readTaskProject(ws, "good-1").degraded, false);
  // path traversal / unsafe ids remain strictly rejected (security unchanged)
  assert.equal(safeTaskId("../good-1"), false);
  assert.throws(() => readTaskProject(ws, "../good-1"), /invalid task id/);
  const esc = path.join(ws, ".dsh", "tasks", "..evil");
  fs.mkdirSync(esc, { recursive: true });
  assert.ok(!listTaskProjects(ws).some(t => t.id === "..evil"));
});

test("PROJECT-LOG.jsonl: BOM/CRLF tolerated; corrupt lines skipped with line-number warnings in task view; strict readLog still throws", () => {
  const ws = tmpDir("prw-compat-ws-");
  const dir = makeTask(ws, "log-1", JSON.stringify(validStatus()));
  const good1 = JSON.stringify({ ts: "2026-12-29T20:00:00+08:00", actor: "Lead", type: "stage", message: "one" });
  const good2 = JSON.stringify({ ts: "2026-12-29T20:01:00+08:00", actor: "PM", type: "task", message: "two" });
  fs.writeFileSync(path.join(dir, "PROJECT-LOG.jsonl"), BOM + good1 + "\r\n{broken-secret-xyz\r\n" + "  \"just-a-string\"  \r\n\r\n" + good2 + "\r\n", "utf8");
  const diag = readLogWithDiagnostics(dir);
  assert.equal(diag.log.length, 2); assert.equal(diag.log[0].message, "one"); assert.equal(diag.log[1].message, "two");
  assert.equal(diag.warnings.length, 2); assert.match(diag.warnings[0], /第 2 行/); assert.match(diag.warnings[1], /第 3 行/);
  assert.ok(!diag.warnings.join("；").includes("broken-secret-xyz"));
  const p = readTaskProject(ws, "log-1");
  assert.equal(p.log.length, 2); assert.ok(p.warnings.some(w => /PROJECT-LOG\.jsonl 第 2 行/.test(w))); assert.equal(p.degraded, true);
  assert.throws(() => readLog(dir), /invalid PROJECT-LOG\.jsonl line 2/);
  // BOM-only-valid file works for strict readLog too
  fs.writeFileSync(path.join(dir, "PROJECT-LOG.jsonl"), BOM + good1 + "\r\n" + good2 + "\r\n", "utf8");
  assert.equal(readLog(dir).length, 2);
  const clean = makeTask(ws, "log-clean", JSON.stringify(validStatus()));
  fs.writeFileSync(path.join(clean, "PROJECT-LOG.jsonl"), BOM + good1 + "\r\n" + good2 + "\r\n", "utf8");
  assert.equal(readTaskProject(ws, "log-clean").degraded, false);
});

test("execution-plan: BOM/whitespace tolerated; missing schemaVersion accepted with warning; corrupt/unsupported warns and falls back (not silent)", () => {
  const dir = tmpDir("prw-compat-plan-");
  const file = path.join(dir, "execution-plan.json");
  // missing plan => null, no warning (legacy blocks view is normal)
  assert.deepEqual(readExecutionPlanWithDiagnostics(dir), { plan: null, warnings: [] });
  assert.equal(readExecutionPlan(dir), null);
  // missing schemaVersion but items array => accepted with warning
  fs.writeFileSync(file, BOM + "  {\"items\":[{\"id\":\"a\"}],\"future\":true}\r\n", "utf8");
  let r = readExecutionPlanWithDiagnostics(dir);
  assert.equal(r.plan.items[0].id, "a"); assert.equal(r.plan.future, true);
  assert.equal(r.warnings.length, 1); assert.match(r.warnings[0], /缺少 schemaVersion/);
  // corrupt JSON
  fs.writeFileSync(file, "{broken", "utf8");
  r = readExecutionPlanWithDiagnostics(dir);
  assert.equal(r.plan, null); assert.match(r.warnings[0], /无法解析.*旧任务块视图/);
  // unsupported schema
  fs.writeFileSync(file, JSON.stringify({ schemaVersion: 2, items: [] }), "utf8");
  r = readExecutionPlanWithDiagnostics(dir);
  assert.equal(r.plan, null); assert.match(r.warnings[0], /schemaVersion 不受支持/);
  // missing items
  fs.writeFileSync(file, JSON.stringify({ schemaVersion: 1 }), "utf8");
  r = readExecutionPlanWithDiagnostics(dir);
  assert.equal(r.plan, null); assert.match(r.warnings[0], /缺少 items 数组/);
  // task/list surfaces the warning instead of silently using blocks
  const ws = tmpDir("prw-compat-ws-");
  const taskDir = makeTask(ws, "plan-bad", JSON.stringify(validStatus({ blocks: [{ id: "A", state: "running" }] })));
  fs.writeFileSync(path.join(taskDir, "execution-plan.json"), BOM + "{broken", "utf8");
  const t = listTaskProjects(ws)[0];
  assert.ok(t.warnings.some(w => /execution-plan\.json 无法解析/.test(w)));
  const p = readTaskProject(ws, "plan-bad");
  assert.equal(p.execution, null); assert.ok(p.warnings.some(w => /execution-plan\.json/.test(w)));
  assert.equal(p.status.blocks[0].id, "A", "legacy blocks still displayed alongside the warning");
});

test("status writes stay strict: BOM status can be updated (rewritten canonical JSON), corrupt/invalid status is rejected without overwrite", () => {
  const ws = tmpDir("prw-compat-ws-");
  const dir = makeTask(ws, "write-bom", BOM + JSON.stringify(validStatus()) + "\r\n");
  const file = path.join(dir, "status.json");
  assert.equal(readStatus(dir).title, "Demo");
  const out = setFreePrw(ws, "write-bom", true);
  assert.equal(out.freePrw, true);
  const rawAfter = fs.readFileSync(file, "utf8");
  assert.equal(rawAfter.startsWith(BOM), false); assert.equal(JSON.parse(rawAfter).freePrw, true);
  // corrupt => write refused, bytes untouched
  const badDir = makeTask(ws, "write-bad", "{broken");
  const badFile = path.join(badDir, "status.json"); const before = sha(badFile);
  assert.throws(() => setFreePrw(ws, "write-bad", true), /invalid status\.json/);
  assert.equal(sha(badFile), before);
  // missing required field => write refused (not treated as success)
  const partialDir = makeTask(ws, "write-partial", JSON.stringify({ title: "x", stage: "y", percent: "50" }));
  const partialFile = path.join(partialDir, "status.json"); const pBefore = sha(partialFile);
  assert.throws(() => setFreePrw(ws, "write-partial", false), /invalid status\.json/);
  assert.equal(sha(partialFile), pBefore);
  assert.throws(() => readStatus(partialDir), /invalid status\.json/);
  // summarize() still uses strict standards for CLI
  assert.throws(() => summarize(partialDir), /invalid status\.json/);
  // normalizeStatusForRead does not mutate input
  const input = { title: "", stage: "", percent: "x", freePrw: "y" };
  const snapshot = JSON.stringify(input);
  normalizeStatusForRead(input, { id: "z" });
  assert.equal(JSON.stringify(input), snapshot);
});

test("auto-advance / watchdog state: BOM/whitespace tolerated; corrupt state stays fail-closed OFF; unknown fields preserved on explicit write", () => {
  const dir = tmpDir("prw-compat-state-");
  const stateFile = path.join(dir, "auto-advance.json");
  // missing => default ON
  assert.equal(readAutoAdvanceState(stateFile).enabled, true);
  // BOM + CRLF + whitespace
  fs.writeFileSync(stateFile, BOM + JSON.stringify({ schemaVersion: 1, enabled: false, futureField: "keep", runtime: { lastCheckAt: 123, lastCheckResult: "normal" } }) + "\r\n  ", "utf8");
  const st = readAutoAdvanceState(stateFile);
  assert.equal(st.enabled, false); assert.equal(st.valid, true); assert.equal(st.runtime.lastCheckAt, 123);
  const rt = readAutoAdvanceRuntime(stateFile, { safe: true });
  assert.equal(rt.lastCheckResult, "normal");
  // explicit plugin write preserves unknown top-level fields and reads BOM file
  writeAutoAdvanceEnabled(stateFile, true);
  const written = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  assert.equal(written.enabled, true); assert.equal(written.futureField, "keep");
  patchAutoAdvanceRuntime(stateFile, (r) => ({ ...r, lastCheckResult: "injected" }));
  assert.equal(readAutoAdvanceRuntime(stateFile, { safe: true }).lastCheckResult, "injected");
  // corrupt => fail-closed OFF (and runtime empty)
  fs.writeFileSync(stateFile, BOM + "{broken", "utf8");
  const bad = readAutoAdvanceState(stateFile);
  assert.equal(bad.enabled, false); assert.equal(bad.valid, false);
  assert.equal(readAutoAdvanceRuntime(stateFile).lastCheckAt, null);
  // wrong type => fail-closed OFF
  fs.writeFileSync(stateFile, JSON.stringify({ enabled: "yes" }), "utf8");
  assert.equal(readAutoAdvanceState(stateFile).enabled, false);
  // bound tasks: BOM status is bound; corrupt is skipped without throwing
  const ws = tmpDir("prw-compat-ws-");
  const d1 = makeTask(ws, "bound-bom", BOM + JSON.stringify(validStatus({ watchSessionId: "sess-1" })));
  makeTask(ws, "bound-bad", BOM + "{broken");
  const bound = readBoundTasks(ws, "sess-1");
  assert.deepEqual(bound.map(b => b.id), ["bound-bom"]); assert.equal(bound[0].dir, d1);
  // watchdog ledger + log lines tolerate BOM/CRLF
  const ledger = path.join(dir, "watchdog-ledger.json");
  fs.writeFileSync(ledger, BOM + JSON.stringify({ retired: [{ id: "s1" }], handovers: [] }) + "\r\n", "utf8");
  assert.equal(readLedger(ledger).retired.length, 1);
  fs.writeFileSync(path.join(dir, "watchdog-log.jsonl"), BOM + JSON.stringify({ at: 1, result: "normal", taskId: "t", summary: "s", detail: "" }) + "\r\n" + JSON.stringify({ at: 2, result: "injected", taskId: "t", summary: "s2", detail: "" }) + "\r\n", "utf8");
  assert.deepEqual(readWatchdogLog(dir, 10).map(e => e.result), ["normal", "injected"]);
});

test("roundtable seats/ROUNDTABLE: BOM/CRLF/whitespace/unknown fields tolerated; corruption still reported (visible, fail-safe defaults, write still blocked by Host)", () => {
  const dir = tmpDir("prw-compat-rt-");
  const rt = path.join(dir, "roundtable"); fs.mkdirSync(rt, { recursive: true });
  assert.equal(readSeatsConfig(dir).status, "missing");
  const custom = [{ id: "custom-abcdef12", name: "法务席", angle: "合规", prompt: "提示", enabled: true, future: 1 }];
  fs.writeFileSync(path.join(rt, "seats.json"), BOM + "  " + JSON.stringify({ schemaVersion: 1, revision: 3, updatedAt: "2026-12-29T20:00:00+08:00", custom, extraTop: true }) + "\r\n", "utf8");
  const s = readSeatsConfig(dir);
  assert.equal(s.status, "ok"); assert.equal(s.config.revision, 3); assert.equal(s.config.custom[0].name, "法务席"); assert.equal(s.config.custom[0].enabled, true);
  // corrupt seats config => corrupt status + defaults (existing fail-safe), not silently "ok"
  fs.writeFileSync(path.join(rt, "seats.json"), BOM + "{broken", "utf8");
  const sc = readSeatsConfig(dir);
  assert.equal(sc.status, "corrupt"); assert.ok(sc.error); assert.deepEqual(sc.config.custom, []);
  assert.equal(seatsView({ taskDir: dir, rootKey: "K", id: "t", writable: true }).status, "corrupt");
  fs.writeFileSync(path.join(rt, "seats.json"), JSON.stringify({ schemaVersion: 1, revision: 1, custom: [] }), "utf8");
  writeSeatsConfigAtomic(dir, s.config);
  assert.equal(readSeatsConfig(dir).status, "ok");
  // ROUNDTABLE.json BOM + CRLF + extra fields
  const log = {
    schemaVersion: 1, extraTop: true,
    current: { round: 1, status: "open", seats: [...DEFAULT_SEAT_IDS], records: [{ seatId: "proposal", kind: "proposal", summary: "方案", extra: 1 }], extra: 2 },
    frozenRounds: [{ round: 1, frozenAt: "t", planFile: "PLAN-FROZEN.md", participants: [...DEFAULT_SEAT_IDS], noNewObjections: true, costQuestionsClosed: true, minimalEvidenceComplete: true, extra: 3 }],
  };
  fs.writeFileSync(path.join(rt, "ROUNDTABLE.json"), BOM + " " + JSON.stringify(log) + "\r\n\r\n", "utf8");
  const rl = readRoundtableLog(dir);
  assert.equal(rl.status, "ok"); assert.equal(rl.current.round, 1); assert.equal(rl.current.records[0].summary, "方案"); assert.equal(rl.frozenRounds.length, 1);
  assert.deepEqual(rl.missingDefaultSeats, []);
  // missing default seats still warn (existing behavior preserved)
  log.current.seats = [...DEFAULT_SEAT_IDS.filter(x => x !== "cost"), "custom-abcdef12"];
  fs.writeFileSync(path.join(rt, "ROUNDTABLE.json"), JSON.stringify(log), "utf8");
  assert.ok(readRoundtableLog(dir).warnings.some(w => w.startsWith("missing_default_seats")));
  // corrupt ROUNDTABLE => corrupt status
  fs.writeFileSync(path.join(rt, "ROUNDTABLE.json"), BOM + "{broken", "utf8");
  assert.equal(readRoundtableLog(dir).status, "corrupt");
});

test("Host tasks/task routes: warnings returned in API and emitted (sanitized, deduped) via logger.warn; no paid-fallback file created by reads", async () => {
  const root = tmpDir("prw-compat-host-");
  const ws = path.join(root, "ws");
  makeTask(ws, "broken-1", BOM + "{\"secret-marker-xyz\": nope");
  const prwHome = path.join(root, "prw-home"); fs.mkdirSync(prwHome, { recursive: true });
  acceptConsent({ stateDir: prwHome, version: TERMS_VERSION, hash: TERMS_HASH, checkbox: true, now: new Date() });
  const warns = [];
  const routes = new Map();
  const rootAgent = { id: "sess-root", model: { current: () => ({ provider: "prov", model: "lead-paid" }) }, session: { header: { id: "sess-root", agentPreset: "prw-lead" } } };
  const services = {
    webServer: { register(def) { routes.set(def.path, def.handler); return () => routes.delete(def.path); } },
    sessions: { get: (id) => (id === "sess-root" ? { id } : undefined) },
    workingDirectory: { get: (s) => (s && s.id === "sess-root" ? ws : null), defaultDirectory: null },
    agents: { get: (id) => (id === "sess-root" ? rootAgent : undefined) },
    subagents: { rootOf: (a) => a },
    subagentModelSelection: { allowedRoutes: () => [{ provider: "prov", model: "lead-paid" }] },
  };
  const hostCtx = { webServer: services.webServer, get(n) { return services[n]; }, effect() {} };
  const ctx = {
    logger: { info() {}, warn: (m) => warns.push(String(m)) }, on() { return () => {}; }, effect() {}, inject(_d, cb) { cb(hostCtx); return () => {}; }, get(n) { return services[n]; },
  };
  const { apply } = await import("../index.js");
  apply(ctx, {
    prwHome, now: () => 1700000000000, fetchImpl: async () => { throw new Error("no network"); },
    tokenProvider: () => ({ token: "unused", source: "test" }), setIntervalFn: () => ({ unref() {} }), clearIntervalFn() {}, setTimeoutFn: () => ({ unref() {} }), clearTimeoutFn() {},
    taskScanIntervalMs: 600000, requestTimeoutMs: 1000, snapshotDir: path.join(root, "snapshots"),
    freeDetector: { async fullDetect() { return { verified: [], blocked: [], snapshots: {} }; }, async fastCheck() { return { results: {}, candidates: [], anyUnknown: false }; }, async verifyPinnedRoute() { return { ok: false }; } },
  });
  async function request(method, p) {
    const u = new URL(p, "http://127.0.0.1"); const handler = routes.get(u.pathname); assert.ok(handler, p);
    const req = { method, url: p, headers: {}, async *[Symbol.asyncIterator]() {} };
    const res = { status: 0, body: null, writeHead(s) { this.status = s; }, end(s) { if (s) this.body = JSON.parse(s); } };
    await handler(req, res); return { status: res.status, body: res.body };
  }
  const paidFile = path.join(prwHome, "paid-fallback.json");
  let r = await request("GET", "/api/prw-progress/tasks?sessionId=sess-root");
  assert.equal(r.status, 200); assert.equal(r.body.tasks.length, 1); assert.equal(r.body.tasks[0].id, "broken-1");
  assert.ok(r.body.tasks[0].warnings.length > 0); assert.equal(r.body.tasks[0].degraded, true);
  assert.ok(warns.some(w => w.includes("[prw-compat]") && w.includes("broken-1")), "logger.warn outlet");
  assert.ok(!warns.join("\n").includes("secret-marker-xyz"), "logger warning is sanitized");
  const before = warns.length;
  r = await request("GET", "/api/prw-progress/tasks?sessionId=sess-root");
  assert.equal(r.body.tasks[0].warnings.length > 0, true); assert.equal(warns.length, before, "same warning not spammed on polling");
  r = await request("GET", "/api/prw-progress/task?id=broken-1&sessionId=sess-root");
  assert.equal(r.status, 200); assert.equal(r.body.id, "broken-1"); assert.equal(r.body.degraded, true); assert.ok(r.body.warnings.length > 0);
  assert.equal(fs.existsSync(paidFile), false, "read-only GETs never initialize/create the paid fallback file");
});
