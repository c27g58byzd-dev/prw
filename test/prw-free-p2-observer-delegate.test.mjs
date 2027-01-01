// P2 route observer + delegate routing tests (fake DSH event bus / fake ctx, no network).
import test from "node:test";
import assert from "node:assert/strict";
import { installRouteObserver } from "../lib/prw-route-observer.mjs";
import { createFreePrwController } from "../lib/prw-free-prw.mjs";
import { createModelSelectionStore, modelsView } from "../lib/prw-model-selection.mjs";
import { createDelegateTool } from "../lib/prw-delegate-tool.mjs";
import { ROLE_TABLE } from "../lib/prw-role-table.mjs";

const tick = () => new Promise((r) => setImmediate(r));
async function flush(n = 6) { for (let i = 0; i < n; i++) await tick(); }

function fakeEventCtx() {
  const listeners = new Map();
  const agents = new Map();
  const roots = new Map();
  return {
    listeners, agents, roots,
    on(event, fn) { const l = listeners.get(event) ?? []; l.push(fn); listeners.set(event, l); return () => { const i = l.indexOf(fn); if (i >= 0) l.splice(i, 1); }; },
    emit(event, ...args) { for (const fn of [...(listeners.get(event) ?? [])]) fn(...args); },
    get(name) { if (name === "agents") return { get: (id) => agents.get(id), list: () => [...agents.values()] }; return undefined; },
    subagents: { rootOf(a) { return roots.get(a.id) ?? a; } },
  };
}

test("route observer: real pre-step modelSelection is recorded as effective route, next() always called, dispose clears, Lead is read-only", () => {
  const ctx = fakeEventCtx();
  const seen = []; const disposed = [];
  const root = { id: "root", model: { current: () => ({ provider: "prov", model: "lead-paid" }) }, session: { header: { id: "root" } } };
  const child = { id: "child-1", parentSession: "root", model: { current: () => ({ provider: "prov", model: "child-inherited" }) }, session: { header: { id: "child-1", parentSession: "root" } } };
  ctx.agents.set("root", root); ctx.agents.set("child-1", child); ctx.roots.set("child-1", root);
  const roles = new Map([["root", "lead"], ["child-1", "pm"]]);
  const obs = installRouteObserver(ctx, { roleOf: (a) => roles.get(a.id) ?? null, onObservation: (info) => seen.push(info), onDisposed: (i) => disposed.push(i), now: () => 42 });
  ctx.emit("agent/created", { agent: root }); ctx.emit("agent/created", { agent: child });
  assert.equal(obs.snapshot("root").lead.route.model, "lead-paid");
  let nextCalls = 0;
  const listener = ctx.listeners.get("agent/pre-step")[0];
  const ret = listener({ agent: child, modelSelection: { provider: "prov", model: "actual-step-model" }, step: 3, turn: 1 }, () => { nextCalls += 1; return "next-result"; });
  assert.equal(nextCalls, 1, "waterfall next() preserved"); assert.equal(ret, "next-result");
  const snap = obs.snapshot("root");
  assert.deepEqual(snap.children.PM[0].route, { provider: "prov", model: "actual-step-model" });
  assert.equal(snap.children.PM[0].source, "pre-step"); assert.equal(snap.children.PM[0].step, 3);
  assert.ok(seen.some(i => i.role === "PM" && i.route.model === "actual-step-model"));
  assert.equal(snap.lead.route.model, "lead-paid", "Lead route remains readable/observed but never a trigger target");
  // root pre-step also updates the lead actual route
  listener({ agent: root, modelSelection: { provider: "prov", model: "lead-switched" }, step: 1 }, () => undefined);
  assert.equal(obs.snapshot("root").lead.route.model, "lead-switched");
  // disposed child disappears (historical finished calls do not keep triggering)
  ctx.emit("agent/disposed", { agent: child });
  assert.equal(obs.snapshot("root").children.PM.length, 0); assert.equal(disposed.length, 1);
  // daily/non-PRW agents with no role are ignored for role triggers
  const other = { id: "daily-1", model: { current: () => ({ provider: "p", model: "m" }) } };
  ctx.emit("agent/created", { agent: other });
  assert.equal(Object.values(obs.snapshot("daily-1").children).flat().length, 0);
  // next missing/throw does not crash the observer hook
  assert.doesNotThrow(() => listener({ agent: child, modelSelection: null }, undefined));
  obs.dispose();
});

function delegateHarness({ ctrl, store, allowed }) {
  const captured = []; let reserveCalls = 0; const notes = [];
  const ctx = {
    logger: { info() {}, warn() {} }, get(n) { return n === "subagentModelSelection" ? { allowedRoutes: () => (allowed().routes ?? []) } : undefined; },
    subagents: { rootOf: () => ({ id: "root-K" }), async startActivation(spec) { captured.push(spec); return { childId: spec.childId, name: "child" }; } },
  };
  const fakeStore = { reserve() { reserveCalls += 1; return { childId: `child-${reserveCalls}` }; }, markStatus() {} };
  const freePrw = ctrl ? { resolveDispatch: (K, role) => ctrl.resolveDispatch(K, role), noteSpawn: (K, info) => notes.push({ K, ...info }) } : null;
  const { definition, audit } = createDelegateTool(ctx, { table: ROLE_TABLE, store: fakeStore, roleOf: () => "lead", logger: ctx.logger, modelSelection: store, freePrw });
  return { definition, captured, notes, audit, reserves: () => reserveCalls };
}

test("delegate: OFF/default passes no agentOptions; free enabled passes verified free route to startActivation; manual pin wins; blocked when auto role has no valid route", async () => {
  const store = createModelSelectionStore();
  let allowed = { status: "ok", routes: [{ provider: "prov", model: "free-1" }, { provider: "prov", model: "free-2" }, { provider: "prov", model: "paid-1" }] };
  const det = {
    async fullDetect() { return { verified: [{ provider: "prov", model: "free-1", roles: ["PM", "Review", "WH"] }], blocked: [], snapshots: {} }; },
    async fastCheck() { return { candidates: [{ provider: "prov", model: "free-2", probe: { state: "ok" } }], results: {}, anyUnknown: false }; },
    async verifyPinnedRoute(o) { return { ok: o.model === "free-1" || o.model === "free-2", roles: [o.role], reason: o.model === "paid-1" ? "not_currently_free_eligible" : null }; },
  };
  const ctrl = createFreePrwController({ modelSelection: store, allowedFn: () => allowed, detector: det, now: () => 1000, setIntervalFn: () => ({ unref() {} }), clearIntervalFn: () => {}, snapshotDir: null });
  const caller = { id: "root-K" };
  // OFF: default -> no agentOptions, no key
  let h = delegateHarness({ ctrl: null, store, allowed: () => allowed });
  await h.definition.execute({ role: "pm", task: "t" }, { agent: caller });
  assert.equal("agentOptions" in h.captured[0], false); assert.equal(h.audit.at(-1).modelSource, "default");
  // free enabled, all auto roles default -> PM gets verified free route
  ctrl.enable("root-K"); await flush();
  assert.equal(ctrl.view("root-K").state, "FREE_SILENT");
  h = delegateHarness({ ctrl, store, allowed: () => allowed });
  const r1 = await h.definition.execute({ role: "pm", task: "t" }, { agent: caller });
  assert.deepEqual(h.captured[0].agentOptions, { provider: "prov", model: "free-1" });
  assert.equal(h.audit.at(-1).modelSource, "free");
  assert.equal("agentPreset" in h.captured[0], false);
  assert.equal(h.notes.length, 1); assert.equal(h.notes[0].childId, r1.childId); assert.equal(h.notes[0].role, "PM"); assert.equal(h.notes[0].source, "free");
  // manual paid pin wins and is passed (and causes degraded), never overwritten by free
  store.setPin("root-K", "Review", { provider: "prov", model: "paid-1" }); ctrl.onPinChanged("root-K"); await flush();
  assert.equal(ctrl.view("root-K").state, "DEGRADED_FAST_WATCH");
  const h2 = { ...h }; h2.captured = h.captured;
  const pmTool = createDelegateTool(
    { logger: { info() {}, warn() {} }, get(n) { return n === "subagentModelSelection" ? { allowedRoutes: () => allowed.routes } : undefined; }, subagents: { rootOf: () => ({ id: "root-K" }), async startActivation(spec) { h.captured.push(spec); return { childId: spec.childId, name: "child" }; } } },
    { table: ROLE_TABLE, store: { reserve() { return { childId: "child-manual" }; }, markStatus() {} }, roleOf: () => "pm", logger: { info() {}, warn() {} }, modelSelection: store, freePrw: { resolveDispatch: (K, role) => ctrl.resolveDispatch(K, role), noteSpawn: () => {} } },
  ).definition;
  const before = h.captured.length;
  await pmTool.execute({ role: "review", task: "t" }, { agent: caller });
  assert.deepEqual(h.captured[before].agentOptions, { provider: "prov", model: "paid-1" });
  // allowed list drops the free route -> auto role blocked, no reserve / no startActivation / no silent fallback
  allowed = { status: "ok", routes: [{ provider: "prov", model: "paid-1" }] };
  let h3Reserves = 0; const h3Captured = [];
  const whTool = createDelegateTool(
    { logger: { info() {}, warn() {} }, get(n) { return n === "subagentModelSelection" ? { allowedRoutes: () => allowed.routes } : undefined; }, subagents: { rootOf: () => ({ id: "root-K" }), async startActivation(spec) { h3Captured.push(spec); return { childId: spec.childId, name: "c" }; } } },
    { table: ROLE_TABLE, store: { reserve() { h3Reserves += 1; return { childId: "x" }; }, markStatus() {} }, roleOf: () => "pm", logger: { info() {}, warn() {} }, modelSelection: store, freePrw: { resolveDispatch: (K, role) => ctrl.resolveDispatch(K, role), noteSpawn: () => {} } },
  ).definition;
  await assert.rejects(() => whTool.execute({ role: "wh", task: "t" }, { agent: caller }), (e) => e.code === "PRW_DELEGATE_FREE_ROUTE_UNAVAILABLE");
  assert.equal(h3Reserves, 0); assert.equal(h3Captured.length, 0);
  // manual pin not allowed -> blocked as before
  allowed = { status: "ok", routes: [] };
  await assert.rejects(() => pmTool.execute({ role: "review", task: "t" }, { agent: caller }), (e) => e.code === "PRW_DELEGATE_MODEL_UNAVAILABLE");
});

test("delegate: DETECTING_FULL blocks new dispatch of auto roles (no paid/default fallback); manual pins still dispatch; Lead can never be delegated to", async () => {
  const store = createModelSelectionStore();
  let resolveFull; const pending = new Promise((r) => { resolveFull = r; });
  const ctrl = createFreePrwController({ modelSelection: store, allowedFn: () => ({ status: "ok", routes: [{ provider: "prov", model: "paid-1" }, { provider: "prov", model: "free-1" }] }), detector: { async fullDetect() { return pending; }, async fastCheck() { return {}; }, async verifyPinnedRoute() { return { ok: true, roles: ["PM"] }; } }, now: () => 10, setIntervalFn: () => ({ unref() {} }), clearIntervalFn: () => {}, snapshotDir: null });
  ctrl.enable("root-K"); await flush(2);
  assert.equal(ctrl.view("root-K").state, "DETECTING_FULL");
  const h = delegateHarness({ ctrl, store, allowed: () => ({ status: "ok", routes: [{ provider: "prov", model: "paid-1" }, { provider: "prov", model: "free-1" }] }) });
  await assert.rejects(() => h.definition.execute({ role: "pm", task: "t" }, { agent: { id: "root-K" } }), (e) => e.code === "PRW_DELEGATE_FREE_ROUTE_UNAVAILABLE");
  assert.equal(h.reserves(), 0); assert.equal(h.captured.length, 0);
  await assert.rejects(() => h.definition.execute({ role: "lead", task: "t" }, { agent: { id: "root-K" } }), (e) => e.code === "PRW_DELEGATE_SELF");
  // a manual pin is still honored while full detection runs
  store.setPin("root-K", "Review", { provider: "prov", model: "paid-1" });
  const pmTool = createDelegateTool(
    { logger: { info() {}, warn() {} }, get(n) { return n === "subagentModelSelection" ? { allowedRoutes: () => [{ provider: "prov", model: "paid-1" }] } : undefined; }, subagents: { rootOf: () => ({ id: "root-K" }), async startActivation(spec) { h.captured.push(spec); return { childId: spec.childId, name: "c" }; } } },
    { table: ROLE_TABLE, store: { reserve() { return { childId: "child-r" }; }, markStatus() {} }, roleOf: () => "pm", logger: { info() {}, warn() {} }, modelSelection: store, freePrw: { resolveDispatch: (K, role) => ctrl.resolveDispatch(K, role), noteSpawn: () => {} } },
  ).definition;
  await pmTool.execute({ role: "review", task: "t" }, { agent: { id: "root-K" } });
  assert.deepEqual(h.captured[0].agentOptions, { provider: "prov", model: "paid-1" });
  ctrl.cancel("root-K"); resolveFull({ verified: [], blocked: [], snapshots: {} }); await flush();
  assert.equal(ctrl.view("root-K").state, "OFF");
});

test("modelsView embeds free view + observed Lead route; old production client fields (pin/state) stay compatible", async () => {
  const store = createModelSelectionStore();
  let allowed = { status: "ok", routes: [{ provider: "prov", model: "free-1" }] };
  const ctrl = createFreePrwController({ modelSelection: store, allowedFn: () => allowed, detector: { async fullDetect() { return { verified: [{ provider: "prov", model: "free-1", roles: ["PM", "Review", "WH"] }], blocked: [], snapshots: {} }; }, async fastCheck() { return {}; }, async verifyPinnedRoute() { return { ok: false }; } }, now: () => 1, setIntervalFn: () => ({ unref() {} }), clearIntervalFn: () => {}, snapshotDir: null, observer: { snapshot: () => ({ lead: { route: { provider: "prov", model: "lead-paid" }, at: 5, source: "model.current" }, children: { PM: [], Review: [], WH: [] } }) } });
  ctrl.enable("root-K"); await flush();
  const hostCtx = { get: (n) => n === "subagentModelSelection" ? { allowedRoutes: () => allowed.routes } : undefined };
  const v = modelsView(hostCtx, store, { rootId: "root-K", isChild: false }, { free: ctrl.view("root-K"), lead: { route: { provider: "prov", model: "lead-paid" }, at: 5, source: "model.current" } });
  assert.equal(v.roles.PM.state, "default"); assert.equal(v.roles.PM.verified, true); assert.equal(v.roles.PM.source, "free"); assert.deepEqual(v.roles.PM.effective, { provider: "prov", model: "free-1" });
  assert.equal(v.free.state, "FREE_SILENT"); assert.equal(v.free.enabled, true); assert.ok(v.free.kicker.includes("new PRW subagent dispatches only, this run"));
  assert.equal(v.roles.PM.verified, true);
  assert.equal(v.lead.readonly, true); assert.equal(v.lead.route.model, "lead-paid");
  assert.ok(v.free.notes.silentBlindSpot.includes("静默转收费")); assert.ok(v.free.notes.lead.includes("不保证 Lead 免费"));
  const child = modelsView(hostCtx, store, { rootId: "root-K", isChild: true }, { free: ctrl.view("root-K"), lead: null });
  assert.equal(child.writable, false);
});
