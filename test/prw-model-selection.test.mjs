import test from "node:test"; import assert from "node:assert/strict";
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
import { createModelSelectionStore, normalizeRoute, allowedRoutesFromCtx, isRouteAllowed, resolveLiveRoot, modelsView } from "../lib/prw-model-selection.mjs";
import { readAutoAdvanceRuntime, patchAutoAdvanceRuntime, readAutoAdvanceState, writeAutoAdvanceEnabled, taskLastActivityMs, appendWatchdogLog, readWatchdogLog, createAutoAdvanceController } from "../lib/prw-auto-advance.mjs";
import { createDelegateTool } from "../lib/prw-delegate-tool.mjs";
import { ROLE_TABLE } from "../lib/prw-role-table.mjs";
import { getSharedModelSelection, resetSharedModelSelection } from "../lib/prw-model-selection.mjs";

test("model selection store: per-root in-memory pins, defaults, invalid role/route rejected, Lead not a target; new store/restart resets; roots isolated", () => {
  const st = createModelSelectionStore();
  const d = st.get("root-A"); assert.equal(d.revision, 0); assert.equal(d.roles.PM.pin, null); assert.equal(d.roles.Review.pin, null); assert.equal(d.roles.WH.pin, null);
  st.setPin("root-A", "PM", { provider: "provA", model: "fast-1" });
  assert.deepEqual(st.get("root-A").roles.PM.pin, { provider: "provA", model: "fast-1" }); assert.equal(st.get("root-B").roles.PM.pin, null, "roots isolated");
  assert.throws(() => st.setPin("root-A", "Lead", { provider: "p", model: "m" }), /PM, Review or WH/);
  assert.throws(() => st.setPin("root-A", "Unknown", null), /PM, Review or WH/);
  assert.throws(() => st.setPin("root-A", "Review", { provider: "", model: "m" }), /route must be/);
  st.setPin("root-A", "Review", null); assert.equal(st.get("root-A").roles.Review.pin, null); assert.equal(st.get("root-A").roles.PM.pin.provider, "provA", "writing one role keeps others");
  assert.equal(createModelSelectionStore().get("root-A").roles.PM.pin, null, "new run/store = all default (no persistence)");
  assert.equal(normalizeRoute({ provider: "p", model: "m" }).model, "m"); assert.equal(normalizeRoute({ provider: "p\u0000x", model: "m" }), null);
});
test("allowedRoutes live sampling + modelsView: disabled => only default; allowed validates pins; unavailable pins stay visible but blocked; Lead readonly with null route and honest note", () => {
  const calls = { n: 0 }; const ctx = { get(name) { if (name !== "subagentModelSelection") return undefined; return { allowedRoutes() { calls.n++; return calls.n === 1 ? [{ provider: "p", model: "m1" }] : undefined; } }; } };
  assert.deepEqual(allowedRoutesFromCtx(ctx), { status: "ok", routes: [{ provider: "p", model: "m1" }] });
  assert.deepEqual(allowedRoutesFromCtx(ctx), { status: "disabled", routes: [] }, "each call samples live (disabled now)");
  assert.deepEqual(allowedRoutesFromCtx({}), { status: "unavailable", routes: [] });
  const st = createModelSelectionStore(); st.setPin("K", "PM", { provider: "p", model: "m1" }); st.setPin("K", "Review", { provider: "p", model: "gone" });
  const ok = { get() { return { allowedRoutes: () => [{ provider: "p", model: "m1" }] }; } };
  const v1 = modelsView(ok, st, { rootId: "K", isChild: false });
  assert.equal(v1.writable, true); assert.equal(v1.roles.PM.state, "manual"); assert.equal(v1.roles.Review.state, "unavailable"); assert.equal(v1.roles.WH.state, "default");
  assert.equal(v1.lead.readonly, true); assert.equal(v1.lead.route, null); assert.ok(v1.lead.note.includes("暂不可读取")); assert.equal(v1.free.state, "unavailable"); assert.equal(v1.free.enabled, false);
  const dis = modelsView(ctx, st, { rootId: "K", isChild: true }); assert.equal(dis.writable, false); assert.equal(dis.roles.PM.state, "unavailable"); assert.equal(dis.allowedStatus, "disabled");
  assert.equal(isRouteAllowed({ provider: "p", model: "m1" }, { status: "disabled", routes: [] }), false);
});
test("resolveLiveRoot: only live prw-lead roots accepted; daily/non-PRW/offline/child handled; extra scope fields ignored", () => {
  const rootAgent = { id: "sess-root", session: { header: { id: "sess-root", agentPreset: "prw-lead" } } }; const childAgent = { id: "child-1", parentSession: "sess-root", session: { header: { id: "child-1", parentSession: "sess-root", agentPreset: "prw-lead" } } };
  const daily = { id: "sess-daily", session: { header: { id: "sess-daily", agentPreset: "daily-mode" } } };
  const agents = new Map([["sess-root", rootAgent], ["child-1", childAgent], ["sess-daily", daily]]);
  const ctx = { get(n) { if (n === "agents") return { get: (id) => agents.get(id) }; if (n === "subagents") return { rootOf: (a) => a.id === "child-1" ? rootAgent : a }; if (n === "agentPresets") return undefined; return undefined; } };
  const r = resolveLiveRoot(ctx, "sess-root"); assert.equal(r.ok, true); assert.equal(r.rootId, "sess-root"); assert.equal(r.isChild, false);
  const c = resolveLiveRoot(ctx, "child-1"); assert.equal(c.ok, true); assert.equal(c.rootId, "sess-root"); assert.equal(c.isChild, true);
  assert.equal(resolveLiveRoot(ctx, "sess-daily").ok, false); assert.equal(resolveLiveRoot(ctx, "missing").ok, false); assert.equal(resolveLiveRoot(ctx, "").ok, false);
});
test("watchdog runtime: defaults/sanitize, normal tick keeps lastError, writeEnabled preserves runtime, safe view strips sessionId; watchdog logs never refresh stale activity (M2)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "prw-rt-")); const stateFile = path.join(dir, "auto-advance.json");
  const e = readAutoAdvanceRuntime(stateFile); assert.deepEqual(e, { lastCheckAt: null, lastCheckResult: null, nextCheckAt: null, lastHeartbeatResult: null, heartbeatLogAt: null, lastError: null, lastFiredAt: null, recent: [] });
  patchAutoAdvanceRuntime(stateFile, (r) => ({ ...r, lastCheckAt: 1000, lastCheckResult: "injected", lastError: { at: 1000, taskId: "t", reason: "stale" }, lastFiredAt: { at: 1000, taskId: "t", sessionId: "secret-sid" }, recent: [{ at: 1000, result: "injected", taskId: "t" }] }));
  writeAutoAdvanceEnabled(stateFile, false); const st = readAutoAdvanceState(stateFile); assert.equal(st.enabled, false); assert.equal(st.runtime.lastCheckResult, "injected", "toggle preserves runtime");
  assert.equal("sessionId" in readAutoAdvanceRuntime(stateFile, { safe: true }).lastFiredAt, false, "safe view strips sessionId"); assert.equal(readAutoAdvanceRuntime(stateFile).lastFiredAt.sessionId, "secret-sid");
  fs.writeFileSync(stateFile, JSON.stringify({ enabled: true, runtime: { lastCheckAt: "bad", lastCheckResult: "paused", lastError: { at: 5, reason: "bogus" }, recent: [{ at: 5, result: "normal" }, { at: 5, result: "weird" }] } }));
  const s = readAutoAdvanceRuntime(stateFile, { safe: true }); assert.equal(s.lastCheckAt, null); assert.equal(s.lastCheckResult, null); assert.equal(s.lastError, null); assert.deepEqual(s.recent, [{ at: 5, result: "normal" }]);
  // stale: watchdog lines never count; non-watchdog ts does; invalid ts never falls back to file mtime
  const taskDir = path.join(dir, "task"); fs.mkdirSync(taskDir, { recursive: true }); fs.writeFileSync(path.join(taskDir, "status.json"), "{}"); const old = Date.now() - 3600_000; fs.utimesSync(path.join(taskDir, "status.json"), new Date(old), new Date(old));
  fs.writeFileSync(path.join(taskDir, "PROJECT-LOG.jsonl"), JSON.stringify({ ts: new Date().toISOString(), actor: "自动推进", type: "watchdog", message: "old watchdog" }) + "\n");
  assert.ok(taskLastActivityMs(taskDir) < Date.now() - 3000_000, "watchdog-only log must not refresh activity");
  fs.appendFileSync(path.join(taskDir, "PROJECT-LOG.jsonl"), JSON.stringify({ ts: "not-a-date", type: "task", message: "bad ts" }) + "\n"); assert.ok(taskLastActivityMs(taskDir) < Date.now() - 3000_000, "invalid ts never falls back to mtime");
  fs.appendFileSync(path.join(taskDir, "PROJECT-LOG.jsonl"), JSON.stringify({ ts: new Date().toISOString(), type: "task", message: "real progress" }) + "\n"); assert.ok(taskLastActivityMs(taskDir) > Date.now() - 60_000, "real non-watchdog entry refreshes activity");
  appendWatchdogLog(dir, { at: Date.now(), result: "normal", taskId: "t", summary: "心跳正常", detail: "d" }); const wl = readWatchdogLog(dir); assert.equal(wl.length, 1); assert.equal(wl[0].result, "normal");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("delegate agentOptions: manual pin (validated live) is passed to startActivation for PM/Review/WH; default passes no agentOptions key; non-whitelisted pin and rootOf failure reject BEFORE reserve/startActivation", async () => {
  const table = ROLE_TABLE instanceof Map ? ROLE_TABLE : new Map(Object.entries(ROLE_TABLE));
  const captured = []; let allowedNow = [{ provider: "provA", model: "fast-1" }]; let reserveCalls = 0; let rootThrows = false;
  const ms = createModelSelectionStore(); ms.setPin("sess-root", "PM", { provider: "provA", model: "fast-1" });
  const ctx = {
    logger: { info() {}, warn() {} },
    get(n) { return n === "subagentModelSelection" ? { allowedRoutes: () => allowedNow } : undefined; },
    subagents: { rootOf(a) { if (rootThrows) throw new Error("root unavailable"); return { id: "sess-root" }; }, async startActivation(spec) { captured.push(spec); return { childId: spec.childId, name: "child" }; } },
  };
  const store = { reserve() { reserveCalls++; return { childId: "child-1" }; }, markStatus() {} };
  const { definition } = createDelegateTool(ctx, { table, store, roleOf: () => "lead", logger: ctx.logger, modelSelection: ms });
  const caller = { id: "sess-root" };
  const r1 = await definition.execute({ role: "pm", task: "do it" }, { agent: caller, signal: undefined });
  assert.equal(r1.childId, "child-1"); assert.deepEqual(captured[0].agentOptions, { provider: "provA", model: "fast-1" }); assert.equal("agentPreset" in captured[0], false);
  ms.setPin("sess-root", "PM", null);
  await definition.execute({ role: "pm", task: "default" }, { agent: caller });
  assert.equal("agentOptions" in captured[1], false, "default passes no agentOptions (DSH native default/inherit)");
  // non-whitelisted manual pin: rejected before reserve / startActivation
  ms.setPin("sess-root", "PM", { provider: "provB", model: "paid-x" }); reserveCalls = 0; const before = captured.length;
  await assert.rejects(() => definition.execute({ role: "pm", task: "t" }, { agent: caller }), (e) => e.code === "PRW_DELEGATE_MODEL_UNAVAILABLE");
  assert.equal(reserveCalls, 0, "invalid pin rejected before identity reserve"); assert.equal(captured.length, before, "no startActivation");
  // rootOf failure: rejected before reserve/startActivation
  ms.setPin("sess-root", "PM", null); rootThrows = true; reserveCalls = 0;
  await assert.rejects(() => definition.execute({ role: "pm", task: "t" }, { agent: caller }), (e) => e.code === "PRW_DELEGATE_MODEL_UNAVAILABLE");
  assert.equal(reserveCalls, 0); assert.equal(captured.length, before);
});
test("two apply halves share the process-level model selection singleton; reset = fresh defaults", () => {
  resetSharedModelSelection(); const a = getSharedModelSelection(); const b = getSharedModelSelection(); assert.equal(a, b, "same singleton across calls/module instances");
  a.setPin("root-X", "WH", { provider: "provA", model: "fast-1" }); assert.equal(b.get("root-X").roles.WH.pin.model, "fast-1");
  resetSharedModelSelection(); assert.equal(getSharedModelSelection().get("root-X").roles.WH.pin, null, "fresh store = all default");
});
test("watchdog tick unexpected error produces lastCheckResult=error + lastError(reason=error) + error log, never throws", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "prw-err-")); const stateFile = path.join(dir, "auto-advance.json"); fs.writeFileSync(stateFile, JSON.stringify({ schemaVersion: 1, enabled: true }), "utf8");
  const ctx = { on() { return () => {}; }, get() { return undefined; } }; let boom = false; let ticks = 0;
  const ctl = createAutoAdvanceController({ ctx, stateFile, now: () => { ticks++; if (boom) throw new Error("boom-now"); return Date.now(); }, intervalMs: 1000, setIntervalFn: () => { throw new Error("timer not needed"); }, isAllowed: () => true });
  // do not start(); call tick directly: first invocation calls now() inside tickInner -> throws -> wrapper records error using fallback now
  boom = true; const r = ctl.tick(); assert.equal(r.result, "error");
  const rt = readAutoAdvanceRuntime(stateFile, { safe: true }); assert.equal(rt.lastCheckResult, "error"); assert.equal(rt.lastError.reason, "error"); assert.equal(rt.lastError.taskId, null); assert.equal(rt.recent.at(-1).result, "error");
  const wl = readWatchdogLog(dir); assert.equal(wl.at(-1).result, "error"); assert.ok(wl.at(-1).summary.includes("异常"));
  fs.rmSync(dir, { recursive: true, force: true });
});
