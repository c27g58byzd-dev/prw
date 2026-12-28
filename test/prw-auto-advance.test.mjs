import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import { readAutoAdvanceRuntime, readWatchdogLog, HEARTBEAT_LOG_MS } from "../lib/prw-auto-advance.mjs";
import fs from "node:fs";
import path from "node:path";
import {
  createAutoAdvanceController, readAutoAdvanceState, writeAutoAdvanceEnabled, autoAdvanceStatePath,
  handoverLegacyWatchdog, readLedger, readBoundTasks, isActiveBoundTask,
} from "../lib/prw-auto-advance.mjs";

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function workspaceWithTask({ sessionId = "session-root-1", failed = false, blockers = [], needsDecision = [], stage = "build", watch = true, staleMin = 20 } = {}) {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "prw-adv-ws-"));
  const dir = path.join(ws, ".dsh", "tasks", "demo");
  fs.mkdirSync(dir, { recursive: true });
  const status = { title: "Demo", stage, percent: 40, blockers, needsDecision, failed };
  if (watch) status.watchSessionId = sessionId;
  fs.writeFileSync(path.join(dir, "status.json"), JSON.stringify(status), "utf8");
  fs.writeFileSync(path.join(dir, "PROJECT-LOG.jsonl"), JSON.stringify({ ts: "t", actor: "pm", type: "task", message: "x" }) + "\n", "utf8");
  if (staleMin > 0) { const old = Date.now() - staleMin * 60000; fs.utimesSync(path.join(dir, "status.json"), old / 1000, old / 1000); fs.utimesSync(path.join(dir, "PROJECT-LOG.jsonl"), old / 1000, old / 1000); }
  return { ws, dir };
}
function fakeCtx(ws, preset = "prw-lead") {
  const handlers = new Map(); const intervals = [];
  const ctx = {
    get(name) {
      if (name === "workingDirectory") return { get: (session) => session && session.cwd };
      if (name === "agentPresets") return { composedPreset: (agentCtx) => agentCtx && agentCtx.preset ? agentCtx.preset : null };
      return undefined;
    },
    on(event, fn) { const l = handlers.get(event) ?? []; l.push(fn); handlers.set(event, l); return () => { const a = handlers.get(event) || []; const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1); }; },
  };
  return { ctx, handlers, intervals };
}
function fakeAgent(id, ws, preset = "prw-lead", extra = {}) {
  const a = {
    id, status: "idle", ctx: { preset }, calls: [],
    session: { header: { id, agentPreset: preset, ...(extra.origin ? { origin: extra.origin } : {}) }, cwd: ws },
    followup(msg) { a.calls.push(msg); },
    whenIdle: async () => {},
  };
  return a;
}
function mkWsAndState(opts = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "prw-adv-home-"));
  const stateFile = autoAdvanceStatePath(path.join(home, "prw"));
  writeAutoAdvanceEnabled(stateFile, opts.enabled ?? true);
  const w = workspaceWithTask(opts);
  return { home, stateFile, ...w };
}

test("state file: missing => default ON; corrupt => fail-closed OFF; setEnabled persists", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "prw-adv-state-"));
  const f = autoAdvanceStatePath(path.join(home, "prw"));
  assert.equal(readAutoAdvanceState(f).enabled, true, "missing file defaults ON");
  writeAutoAdvanceEnabled(f, false); assert.equal(readAutoAdvanceState(f).enabled, false);
  fs.writeFileSync(f, "{bad json"); assert.equal(readAutoAdvanceState(f).enabled, false, "corrupt => OFF");
  fs.writeFileSync(f, JSON.stringify({ enabled: "yes" })); assert.equal(readAutoAdvanceState(f).enabled, false);
  writeAutoAdvanceEnabled(f, true); assert.equal(readAutoAdvanceState(f).enabled, true);
});

test("plugin-owned watchdog: stale bound idle PRW root => ONE followup with UUID/role/source + watchdog log; silent otherwise; 3/10min limiter", () => {
  const { stateFile, ws, dir } = mkWsAndState();
  const { ctx, handlers, intervals } = fakeCtx(ws);
  let nowT = Date.now();
  const anomalies = [];
  const ctl = createAutoAdvanceController({
    ctx, stateFile, now: () => nowT, staleMs: 10 * 60000,
    setIntervalFn: (fn, ms) => { const t = { id: intervals.length + 1, fn, ms }; intervals.push(t); return t; },
    clearIntervalFn: (id) => { const it = intervals.find(x => x.id === id?.id); if (it) it.cleared = true; },
    onWatchdogAnomaly: (a) => anomalies.push(a),
  });
  ctl.start();
  assert.equal(intervals.length, 1); assert.equal(intervals[0].ms, 300000);
  const agent = fakeAgent("session-root-1", ws);
  for (const fn of handlers.get("agent/created") || []) fn({ agent, source: "startup" });
  const ageTask = () => { const old = Date.now() - 20 * 60000; fs.utimesSync(path.join(dir, "status.json"), old / 1000, old / 1000); fs.utimesSync(path.join(dir, "PROJECT-LOG.jsonl"), old / 1000, old / 1000); };
  const r1 = ctl.tick();
  assert.equal(r1.sent, 1); assert.equal(agent.calls.length, 1);
  const msg = agent.calls[0];
  assert.match(msg.id, UUID_V4); assert.equal(msg.role, "user"); assert.deepEqual(msg.source, { kind: "prw-watchdog" });
  assert.ok(Array.isArray(msg.content) && msg.content[0].text.includes("demo"));
  assert.equal(anomalies.length, 1); assert.equal(anomalies[0].taskId, "demo");
  assert.ok(fs.readFileSync(path.join(path.dirname(stateFile), "watchdog-log.jsonl"), "utf8").includes("injected"), "watchdog log lives in the plugin dir, not the task PROJECT-LOG"); assert.equal(fs.readFileSync(path.join(dir, "PROJECT-LOG.jsonl"), "utf8").includes("自动巡检"), false);
  // second tick inside the same 10 minutes: limiter blocks (3 per 10 min total; first call already consumed 1; allow until 3)
  // each injection appends a watchdog log (refreshing mtime), so re-age the task to simulate 10 more minutes of silence
  ageTask(); ctl.tick(); ageTask(); ctl.tick(); ageTask(); const r4 = ctl.tick();
  assert.equal(agent.calls.length, 3, "capped at 3 per 10 minutes");
  assert.equal(r4.sent, 0);
  nowT += 10 * 60000 + 1;
  ageTask();
  assert.equal(ctl.tick().sent, 1, "window expires and resumes");
  // OFF: interval cleared and tick silent
  ctl.setEnabled(false);
  assert.equal(intervals[0].cleared, true, "turning auto-advance off clears the interval");
  assert.equal(ctl.tick().sent, 0);
  ctl.dispose();
});

test("watchdog is silent for fresh tasks, unbound tasks, blockers/needsDecision, failed/terminal stages, running agents, daily/standard presets and PRW children", () => {
  const cases = [
    ["fresh", {}, { staleMin: 0 }],
    ["unbound", { watch: false }, {}],
    ["blockers", { blockers: ["wait"] }, {}],
    ["needsDecision", { needsDecision: ["choose"] }, {}],
    ["failedFlag", { failed: true }, {}],
    ["failedStage", { stage: "failed" }, {}],
    ["terminal", { stage: "accepted" }, {}],
  ];
  for (const [label, taskOpts, extra] of cases) {
    const { stateFile, ws } = mkWsAndState({ ...taskOpts, ...extra });
    const { ctx, handlers } = fakeCtx(ws);
    const ctl = createAutoAdvanceController({ ctx, stateFile, staleMs: 10 * 60000, setIntervalFn: () => ({}), clearIntervalFn: () => {} });
    const agent = fakeAgent("session-root-1", ws);
    for (const fn of handlers.get("agent/created") || []) fn({ agent, source: "startup" });
    assert.equal(ctl.tick().sent, 0, `silent for ${label}: ${JSON.stringify(agent.calls)}`);
    ctl.dispose();
  }
  // running agent / daily root / standard root / PRW child => not tracked or silent
  {
    const { stateFile, ws } = mkWsAndState();
    const { ctx, handlers } = fakeCtx(ws);
    const ctl = createAutoAdvanceController({ ctx, stateFile, staleMs: 10 * 60000, setIntervalFn: () => ({}), clearIntervalFn: () => {} });
    const running = fakeAgent("session-root-1", ws); running.status = "running";
    const daily = fakeAgent("s-root", ws, "daily-mode");
    const std = fakeAgent("s-root", ws, "standard");
    const child = fakeAgent("c1", ws, "prw-lead", { origin: { kind: "subagent" } });
    for (const fn of handlers.get("agent/created") || []) for (const a of [running, daily, std, child]) fn({ agent: a, source: "startup" });
    assert.equal(ctl.tracked().includes("session-root-1"), true);
    assert.equal(ctl.tracked().includes("c1"), false, "PRW child agents are not watched");
    assert.equal(ctl.tracked().includes("s-root"), false, "daily/standard not watched");
    ctl.tick();
    for (const a of [running, daily, std, child]) assert.equal(a.calls.length, 0);
    ctl.dispose();
  }
});

test("handover: only the explicit id is viewed/paused/verified/recorded; target mismatch/unknown/ended refused; idempotent; never lists or touches other schedules", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "prw-ledger-"));
  const ledgerFile = path.join(home, "prw", "watchdog-ledger.json");
  const entries = new Map([
    ["sched-1", { id: "sched-1", target: { kind: "session", sessionId: "session-root-1" }, status: "active", updatedAt: "u1", title: "PRW 看门狗" }],
    ["other-user", { id: "other-user", target: { kind: "session", sessionId: "session-root-1" }, status: "active", updatedAt: "u9", title: "用户自建 300s 提醒" }],
    ["sched-ended", { id: "sched-ended", target: { kind: "session", sessionId: "session-root-1" }, status: "ended", updatedAt: "u1" }],
    ["sched-mismatch", { id: "sched-mismatch", target: { kind: "session", sessionId: "other-session" }, status: "active", updatedAt: "u1" }],
  ]);
  const calls = [];
  const scheduleService = {
    async view({ id }) { calls.push(["view", id]); return entries.has(id) ? { ...entries.get(id) } : { id, code: "schedule_not_found" }; },
    async edit(req) { calls.push(["edit", req.id, req.action, JSON.stringify(req.patch)]); const e = entries.get(req.id); if (!e) return { id: req.id, code: "schedule_not_found" }; if (req.expectedUpdatedAt !== e.updatedAt) return { id: req.id, code: "schedule_conflict" }; if (req.action === "update") { Object.assign(e, req.patch, { updatedAt: "u2" }); if (req.patch && req.patch.active === false) e.status = "paused"; if (req.patch && req.patch.active === true) e.status = "active"; return { ...e }; } return { id: req.id, deleted: true }; },
    list() { throw new Error("list must never be called"); }, catalog() { throw new Error("catalog must never be called"); },
  };
  const snapshotOthers = () => JSON.stringify([entries.get("other-user"), entries.get("sched-mismatch"), entries.get("sched-ended")]);
  const beforeOthers = snapshotOthers();
  const r = await handoverLegacyWatchdog({ scheduleService, id: "sched-1", sessionId: "session-root-1", stateFile: ledgerFile });
  assert.equal(r.ok, true); assert.equal(entries.get("sched-1").status, "paused");
  assert.deepEqual(calls.map(c => [c[0], c[1]]), [["view", "sched-1"], ["edit", "sched-1"], ["view", "sched-1"]]);
  assert.equal(snapshotOthers(), beforeOthers, "non-ledger schedules are untouched");
  const ledger = readLedger(ledgerFile);
  assert.equal(ledger.retired.length, 1); assert.equal(ledger.retired[0].id, "sched-1");
  // idempotent: already retired => no further view/edit
  calls.length = 0;
  const again = await handoverLegacyWatchdog({ scheduleService, id: "sched-1", sessionId: "session-root-1", stateFile: ledgerFile });
  assert.equal(again.already, true); assert.equal(calls.length, 0);
  // refusals: unknown id, target mismatch, ended
  assert.equal((await handoverLegacyWatchdog({ scheduleService, id: "nope", sessionId: "session-root-1", stateFile: ledgerFile })).error, "not_found");
  assert.equal((await handoverLegacyWatchdog({ scheduleService, id: "sched-mismatch", sessionId: "session-root-1", stateFile: ledgerFile })).error, "target_mismatch");
  assert.equal(entries.get("sched-mismatch").status, "active");
  assert.equal((await handoverLegacyWatchdog({ scheduleService, id: "sched-ended", sessionId: "session-root-1", stateFile: ledgerFile })).error, "ended");
  assert.equal(readLedger(ledgerFile).retired.length, 1, "refused handovers are not recorded");
  // already paused entry: recorded without edit
  entries.set("p", { id: "p", target: { kind: "session", sessionId: "session-root-1" }, status: "paused", updatedAt: "u5" });
  calls.length = 0;
  const rp = await handoverLegacyWatchdog({ scheduleService, id: "p", sessionId: "session-root-1", stateFile: ledgerFile });
  assert.equal(rp.ok, true); assert.ok(!calls.some(c => c[0] === "edit"));
  // service unavailable
  assert.equal((await handoverLegacyWatchdog({ scheduleService: null, id: "x", sessionId: "y", stateFile: ledgerFile })).error, "schedule_service_unavailable");
  // bound task reader only sees watchSessionId matches
  const w = workspaceWithTask(); writeAutoAdvanceEnabled(autoAdvanceStatePath(path.join(home, "prw")), true);
  assert.equal(readBoundTasks(w.ws, "session-root-1").length, 1);
  assert.equal(readBoundTasks(w.ws, "other").length, 0);
  assert.equal(isActiveBoundTask({ stage: "done" }), false);
  assert.equal(isActiveBoundTask({ stage: "build", blockers: [] }), true);
});

test("tick runtime/onAnomaly/rate-limit/switch/heartbeat (M1-M4): normal updates runtime+one throttled heartbeat & never calls onAnomaly; injected sets lastFiredAt/lastError/recent & calls onAnomaly; rate_limited recent dedupe 60s; switch log readable; start sets nextCheckAt; dispose clears", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "prw-tick-")); const ws = path.join(root, "ws"); const taskDir = path.join(ws, ".dsh", "tasks", "demo"); fs.mkdirSync(taskDir, { recursive: true });
  fs.writeFileSync(path.join(taskDir, "status.json"), JSON.stringify({ title: "D", stage: "build", percent: 1, watchSessionId: "sess-1" }), "utf8");
  const stateFile = path.join(root, "auto-advance.json"); fs.writeFileSync(stateFile, JSON.stringify({ schemaVersion: 1, enabled: true }), "utf8");
  const listeners = new Map(); const followups = []; const anomalies = []; const intervals = []; let nowT = Date.now();
  const agent = { id: "sess-1", status: "idle", session: { id: "sess-1", header: { id: "sess-1", agentPreset: "prw-lead" } }, followup(msg) { followups.push(msg); } };
  const ctx = { on(e, f) { const l = listeners.get(e) || []; l.push(f); listeners.set(e, l); return () => {}; }, get(n) { if (n === "workingDirectory") return { get: () => ws }; return undefined; } };
  const ctl = createAutoAdvanceController({ ctx, stateFile, now: () => nowT, staleMs: 600000, setIntervalFn: (fn, ms) => { const t = { fn, ms, unref() {} }; intervals.push(t); return t; }, clearIntervalFn: () => {}, onWatchdogAnomaly: (a) => anomalies.push(a) });
  for (const f of listeners.get("agent/created") || []) f({ agent });
  // fresh task => normal: runtime + heartbeat log once; no followup/onAnomaly
  let r = ctl.tick(); assert.equal(r.result, "normal"); assert.equal(followups.length, 0); assert.equal(anomalies.length, 0);
  let rt = readAutoAdvanceRuntime(stateFile, { safe: true }); assert.equal(rt.lastCheckAt, nowT); assert.equal(rt.lastCheckResult, "normal"); assert.equal(rt.nextCheckAt, nowT + 300000); assert.equal(rt.lastHeartbeatResult, "normal"); assert.equal(rt.heartbeatLogAt, nowT); assert.equal(rt.lastError, null); assert.equal(rt.recent.at(-1).result, "normal");
  let wl = readWatchdogLog(root); assert.equal(wl.length, 1); assert.equal(wl[0].result, "normal"); assert.ok(wl[0].summary.includes("心跳正常"));
  // throttle: +30s not due => no new heartbeat; +30min due => new heartbeat
  nowT += 30000; ctl.tick(); assert.equal(readWatchdogLog(root).length, 1); nowT += HEARTBEAT_LOG_MS; fs.utimesSync(path.join(taskDir, "status.json"), new Date(nowT), new Date(nowT)); ctl.tick(); assert.equal(readWatchdogLog(root).length, 2);
  // age the task 20min => injected
  const old = new Date(nowT - 1200000); fs.utimesSync(path.join(taskDir, "status.json"), old, old); nowT += 1000;
  r = ctl.tick(); assert.equal(r.sent, 1); assert.equal(r.result, "injected"); assert.equal(followups.length, 1); assert.equal(anomalies.length, 1); assert.equal(anomalies[0].taskId, "demo");
  rt = readAutoAdvanceRuntime(stateFile, { safe: true }); assert.equal(rt.lastCheckResult, "injected"); assert.equal(rt.lastError.reason, "stale"); assert.equal(rt.lastError.taskId, "demo"); assert.equal(rt.lastFiredAt.at, nowT); assert.equal(rt.lastFiredAt.taskId, "demo"); assert.equal("sessionId" in rt.lastFiredAt, false); assert.equal(rt.recent.at(-1).result, "injected");
  assert.ok(readWatchdogLog(root).some(x => x.result === "injected")); const _plog = path.join(taskDir, "PROJECT-LOG.jsonl"); assert.equal(fs.existsSync(_plog) ? fs.readFileSync(_plog, "utf8").includes("自动巡检") : false, false, "injected never writes task PROJECT-LOG");
  // two more injections fill the 3/10min limiter; the 4th stale tick is rate_limited (no injection/onAnomaly), recent rate_limited deduped within 60s
  ctl.tick(); ctl.tick(); assert.equal(followups.length, 3); assert.equal(anomalies.length, 3);
  r = ctl.tick(); assert.equal(r.sent, 0); assert.equal(r.result, "rate_limited"); assert.equal(followups.length, 3); assert.equal(anomalies.length, 3);
  rt = readAutoAdvanceRuntime(stateFile, { safe: true }); assert.equal(rt.lastCheckResult, "rate_limited"); assert.equal(rt.lastError.reason, "rate_limited"); const nRate = rt.recent.filter(x => x.result === "rate_limited").length; assert.equal(nRate, 1);
  nowT += 10000; ctl.tick(); rt = readAutoAdvanceRuntime(stateFile, { safe: true }); assert.equal(rt.recent.filter(x => x.result === "rate_limited").length, nRate, "rate_limited recent dedupe <60s"); assert.equal(followups.length, 3);
  // switch off writes readable switch log & clears nextCheckAt; enable -> start sets nextCheckAt
  ctl.setEnabled(false); assert.ok(readWatchdogLog(root).some(x => x.result === "switch" && x.summary.includes("已暂停"))); assert.equal(readAutoAdvanceRuntime(stateFile, { safe: true }).nextCheckAt, null);
  nowT += 5000; ctl.setEnabled(true); assert.equal(readAutoAdvanceRuntime(stateFile, { safe: true }).nextCheckAt, nowT + 300000); assert.ok(readWatchdogLog(root).some(x => x.result === "switch" && x.summary.includes("已开启")));
  // dispose clears nextCheckAt
  ctl.dispose(); assert.equal(readAutoAdvanceRuntime(stateFile, { safe: true }).nextCheckAt, null);
  fs.rmSync(root, { recursive: true, force: true });
});
