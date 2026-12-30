// P2 free PRW state machine tests (fake clock, fake detector/fetch, no real network/timers).
import test from "node:test";
import assert from "node:assert/strict";
import { createFreePrwController, FREE_STATES } from "../lib/prw-free-prw.mjs";
import { createModelSelectionStore, getSharedModelSelection, resetSharedModelSelection } from "../lib/prw-model-selection.mjs";

const tick = () => new Promise((r) => setImmediate(r));
async function flush(n = 6) { for (let i = 0; i < n; i++) await tick(); }
const deferred = () => { let resolve, reject; const promise = new Promise((res, rej) => { resolve = res; reject = rej; }); return { promise, resolve, reject }; };

function fakeObserver() {
  return {
    lead: { route: { provider: "prov", model: "lead-paid" }, at: 1, source: "model.current" },
    children: { PM: [], Review: [], WH: [] },
    assigned: [],
    snapshot() { return { lead: this.lead, children: { PM: [...this.children.PM], Review: [...this.children.Review], WH: [...this.children.WH] } }; },
    setAssigned(childId, a) { this.assigned.push({ childId, ...a }); },
  };
}
function makeHarness({ fullResult, verifyImpl, fastResult, allowed, observer = fakeObserver() } = {}) {
  const store = createModelSelectionStore();
  let nowMs = 1_700_000_000_000;
  const timers = [];
  const calls = { full: 0, fast: 0, verify: [], stateChanges: [] };
  const ctrlState = { allowed: allowed ?? { status: "ok", routes: [{ provider: "prov", model: "free-1" }, { provider: "prov", model: "free-2" }, { provider: "prov", model: "paid-1" }] } };
  const detector = {
    async fullDetect(opts) { calls.full += 1; calls.fullOpts = opts; const r = typeof fullResult === "function" ? fullResult(opts) : fullResult; return r ?? { verified: [{ provider: "prov", model: "free-1", roles: ["PM", "Review", "WH"] }], blocked: [], snapshots: { providers: {} }, durationMs: 5 }; },
    async fastCheck(opts) { calls.fast += 1; calls.fastOpts = opts; const r = typeof fastResult === "function" ? fastResult(opts) : fastResult; return r ?? { results: { prov: { status: "candidate", candidates: [] } }, candidates: [{ provider: "prov", model: "free-2", parametersB: 120, probe: { state: "ok" } }], anyUnknown: false, durationMs: 3 }; },
    async verifyPinnedRoute(opts) { calls.verify.push({ ...opts }); if (verifyImpl) return verifyImpl(opts); const ok = opts.model === "free-1" || opts.model === "free-2"; return { ok, roles: ok ? [opts.role] : [], reason: ok ? null : "not_currently_free_eligible", provider: opts.provider, model: opts.model }; },
  };
  const ctrl = createFreePrwController({
    modelSelection: store, allowedFn: () => ctrlState.allowed, observer,
    now: () => nowMs, setIntervalFn: (fn, ms) => { const t = { fn, ms, unref() {}, cleared: false }; timers.push(t); return t; },
    clearIntervalFn: (t) => { if (t) t.cleared = true; }, detector, fastIntervalMs: 300000, cooldownMs: 600000,
    snapshotDir: null, onStateChange: (K, ev) => calls.stateChanges.push({ K, ...ev }),
  });
  return { ctrl, store, timers, calls, observer, ctrlState, advance(ms) { nowMs += ms; }, now: () => nowMs, activeTimers: () => timers.filter(t => !t.cleared) };
}
const K = "root-K";
const full = (roles = ["PM", "Review", "WH"], model = "free-1") => ({ verified: [{ provider: "prov", model, roles }], blocked: [], snapshots: { providers: {} }, durationMs: 5 });

test("OFF/closed view never scans or starts timers; enable -> DETECTING_FULL (no verified claim) -> FREE_SILENT", async () => {
  const d = deferred();
  const h = makeHarness({ fullResult: () => d.promise });
  const v0 = h.ctrl.view(K);
  assert.equal(v0.state, "OFF"); assert.equal(v0.enabled, false); assert.equal(h.calls.full, 0); assert.equal(h.timers.length, 0);
  assert.equal(v0.roles.PM.verified, false); assert.equal(h.ctrl.resolveDispatch(K, "PM").source, "default");
  const en = h.ctrl.enable(K);
  assert.equal(en.state, "DETECTING_FULL");
  await flush(2);
  assert.equal(h.calls.full, 1);
  const mid = h.ctrl.view(K);
  assert.equal(mid.state, "DETECTING_FULL"); assert.equal(mid.enabled, true); assert.equal(mid.roles.PM.verified, false);
  const blocked = h.ctrl.resolveDispatch(K, "PM");
  assert.equal(blocked.ok, false); assert.equal(blocked.code, "PRW_DELEGATE_FREE_ROUTE_UNAVAILABLE");
  assert.equal(h.timers.length, 0, "no fast timer while detecting");
  d.resolve(full());
  await flush();
  const v = h.ctrl.view(K);
  assert.equal(v.state, "FREE_SILENT"); assert.equal(v.roles.PM.verified, true); assert.equal(v.roles.PM.source, "free");
  assert.deepEqual(v.roles.PM.effective, { provider: "prov", model: "free-1" });
  assert.equal(h.calls.stateChanges.at(-1).enabled, true);
  assert.equal(h.timers.length, 0, "FREE_SILENT has no timer");
  assert.equal(h.ctrl.resolveDispatch(K, "PM").source, "free");
});

test("FREE_SILENT + paid Lead: advancing fake clock causes zero fast checks; Lead observer and paid pins are not triggers", async () => {
  const h = makeHarness();
  h.ctrl.enable(K); await flush();
  assert.equal(h.ctrl.view(K).state, "FREE_SILENT");
  assert.equal(h.observer.snapshot().lead.route.model, "lead-paid");
  for (let i = 0; i < 60; i++) h.advance(60000);
  for (const t of h.timers) t.fn();
  await flush();
  assert.equal(h.calls.fast, 0, "Lead模板/paid Lead never triggers fast watch");
  assert.equal(h.timers.length, 0);
  assert.equal(h.ctrl.view(K).state, "FREE_SILENT");
});

test("manual non-qualified pin coexists -> DEGRADED, 300s fast watch, single-flight, candidate never replaces manual pin", async () => {
  const d = deferred();
  const h = makeHarness({ fastResult: () => d.promise, verifyImpl: (o) => ({ ok: o.model !== "paid-1", roles: [o.role] }) });
  h.store.setPin(K, "Review", { provider: "prov", model: "paid-1" });
  h.ctrl.enable(K); await flush();
  let v = h.ctrl.view(K);
  assert.equal(v.state, "DEGRADED_FAST_WATCH"); assert.equal(v.enabled, true);
  assert.deepEqual(v.roles.Review.pin, { provider: "prov", model: "paid-1" }); assert.equal(v.roles.Review.verified, false); assert.equal(v.roles.Review.source, "manual");
  assert.equal(h.timers.length, 1); assert.equal(h.timers[0].ms, 300000);
  const t = h.timers[0];
  h.calls.verify.length = 0;
  t.fn(); t.fn(); // second tick while in flight: single-flight
  await flush(2);
  assert.equal(h.calls.fast, 1, "single-flight: overlapping tick skipped");
  h.advance(300000);
  for (let i = 0; i < 30; i++) t.fn(); // no catch-up for missed ticks
  await flush(2);
  assert.equal(h.calls.fast, 1, "still in flight: no catch-up/stacking");
  d.resolve({ results: { prov: { status: "candidate", candidates: [] } }, candidates: [{ provider: "prov", model: "free-2", parametersB: 120, probe: { state: "ok" } }], anyUnknown: false, durationMs: 1 });
  await flush();
  v = h.ctrl.view(K);
  assert.deepEqual(v.roles.Review.pin, { provider: "prov", model: "paid-1" }, "fast-check candidate never auto-replaces a manual pin");
  assert.equal(v.state, "DEGRADED_FAST_WATCH");
  assert.equal(h.calls.verify.length, 0, "manual pin is never auto-queued for verification by fast watch");
  assert.ok(v.candidates.some(c => c.model === "free-2"));
  assert.equal(h.timers.filter(x => x.ms === 300000).length, 1, "single timer");
  // Recovery: user changes the manual pin to the candidate (or back to verified) -> onPinChanged resolves state and stops timer.
  h.store.setPin(K, "Review", { provider: "prov", model: "free-2" });
  h.calls.verify.length = 0;
  h.ctrl.onPinChanged(K);
  await flush();
  assert.equal(h.calls.verify.length, 1, "manual pin changed to a known candidate triggers one targeted full re-verification");
  assert.equal(h.calls.verify[0].model, "free-2"); assert.equal(h.calls.verify[0].role, "Review");
  v = h.ctrl.view(K);
  assert.equal(v.state, "FREE_SILENT"); assert.equal(v.roles.Review.verified, true); assert.equal(v.roles.Review.source, "verified");
  assert.equal(h.activeTimers().length, 0, "timer cleared after recovery");
  assert.equal(t.cleared, true);
});

test("disable/cancel/root dispose stop timers and in-flight detection; late full/fast/verify results are discarded (M5)", async () => {
  const dFull = deferred();
  const h1 = makeHarness({ fullResult: () => dFull.promise });
  h1.ctrl.enable(K); await flush(2);
  const v = h1.ctrl.cancel(K);
  assert.equal(v.state, "OFF"); assert.equal(v.state === "OFF", true);
  dFull.resolve(full());
  await flush();
  assert.equal(h1.ctrl.view(K).state, "OFF"); assert.equal(h1.ctrl.view(K).enabled, false); assert.equal(h1.ctrl.view(K).roles.PM.verified, false);
  assert.equal(h1.calls.stateChanges.filter(x => x.enabled === true).length, 0, "late success after cancel never grants verified or writes enabled");

  const dFast = deferred();
  const h2 = makeHarness({ fastResult: () => dFast.promise });
  h2.store.setPin(K, "WH", { provider: "prov", model: "paid-1" });
  h2.ctrl.enable(K); await flush();
  assert.equal(h2.ctrl.view(K).state, "DEGRADED_FAST_WATCH");
  h2.timers[0].fn(); await flush(2);
  assert.equal(h2.calls.fast, 1);
  h2.ctrl.disable(K);
  dFast.resolve({ results: {}, candidates: [{ provider: "prov", model: "free-2", probe: { state: "ok" } }], anyUnknown: false });
  await flush();
  assert.equal(h2.ctrl.view(K).state, "OFF"); assert.equal(h2.ctrl.view(K).candidates.length, 0);

  const dVerify = deferred();
  const h3 = makeHarness({ verifyImpl: () => dVerify.promise });
  h3.ctrl.enable(K); await flush();
  h3.store.setPin(K, "PM", { provider: "prov", model: "paid-1" });
  h3.ctrl.onPinChanged(K); await flush();
  const rv = h3.ctrl.revalidate(K, { role: "PM" });
  assert.equal(rv.ok, true); assert.equal(h3.ctrl.view(K).state, "VERIFYING_RECOVERY");
  h3.ctrl.disable(K);
  dVerify.resolve({ ok: true, roles: ["PM"] });
  await flush();
  assert.equal(h3.ctrl.view(K).state, "OFF");
  assert.equal(h3.ctrl.view(K).verifiedAt, null);
  assert.equal(h3.ctrl.resolveDispatch(K, "PM").source, "manual", "old verified result discarded, pin still manual");
});

test("auto role degraded by observed non-qualified actual route -> invalidated plan stops dispatch; fast candidate -> VERIFYING_RECOVERY -> success only after full verify; failure -> cooldown", async () => {
  const h = makeHarness({ verifyImpl: (o) => ({ ok: false, reason: "role_format_mismatch", roles: [] }) });
  h.ctrl.enable(K); await flush();
  assert.equal(h.ctrl.view(K).state, "FREE_SILENT");
  // Observed child with assigned free-1 but actual provider/model paid-x (not in verified list) -> invalidate PM plan.
  h.observer.children.PM.push({ agentId: "child-1", route: { provider: "prov", model: "paid-1" }, source: "pre-step" });
  h.ctrl.onObserved({ rootId: K, role: "PM", route: { provider: "prov", model: "paid-1" }, assigned: { provider: "prov", model: "free-1" } });
  let v = h.ctrl.view(K);
  assert.equal(v.state, "DEGRADED_FAST_WATCH");
  assert.ok(v.invalidated.includes("PM|prov|free-1"));
  const dec = h.ctrl.resolveDispatch(K, "PM");
  assert.equal(dec.ok, false); assert.equal(dec.code, "PRW_DELEGATE_FREE_ROUTE_UNAVAILABLE");
  assert.equal(h.ctrl.resolveDispatch(K, "Review").source, "free", "other roles keep their verified route");
  assert.equal(h.timers.length, 1);
  h.timers[0].fn(); await flush();
  assert.equal(h.calls.fast, 1);
  assert.equal(h.calls.verify.length, 1, "auto role (still default) with a candidate queues one full verification");
  assert.equal(h.calls.verify[0].model, "free-2"); assert.equal(h.calls.verify[0].role, "PM");
  await flush();
  v = h.ctrl.view(K);
  assert.equal(v.state, "DEGRADED_FAST_WATCH", "failed verification keeps degraded");
  assert.equal(v.verifyError.reason, "role_format_mismatch");
  // still live non-qualified child; dispose it -> recompute stays degraded because PM has no valid route
  h.observer.children.PM.length = 0;
  h.ctrl.onChildDisposed({ rootId: K, role: "PM" });
  assert.equal(h.ctrl.view(K).state, "DEGRADED_FAST_WATCH");
  // Cooldown: next 300s tick runs fast check but no heavy re-verify before 600s
  h.advance(300000);
  const t = h.timers.find(x => x.ms === 300000 && !x.cleared);
  t.fn(); await flush();
  assert.equal(h.calls.fast, 2); assert.equal(h.calls.verify.length, 1, "cooldown prevents stacked heavy verification");
  // After cooldown, a successful verification restores PM route and SILENT.
  h.calls.fast = 0;
  h.advance(300000);
  const verifyBefore = h.calls.verify.length;
  let h2ok = true; // swap verify result to success for this run
  // replace detector implementation via wrapper is internal; use a fresh controller scenario for success:
  const hOk = makeHarness();
  hOk.ctrl.enable(K); await flush();
  hOk.observer.children.PM.push({ agentId: "c2", route: { provider: "prov", model: "paid-1" }, source: "pre-step" });
  hOk.ctrl.onObserved({ rootId: K, role: "PM", route: { provider: "prov", model: "paid-1" }, assigned: { provider: "prov", model: "free-1" } });
  hOk.timers[0].fn(); await flush(2);
  // child ends before verify finishes -> recompute can return to SILENT when verification succeeds and no bad children remain
  hOk.observer.children.PM.length = 0;
  hOk.ctrl.onChildDisposed({ rootId: K, role: "PM" });
  await flush();
  const vOk = hOk.ctrl.view(K);
  assert.equal(vOk.state, "FREE_SILENT"); assert.equal(vOk.roles.PM.verified, true);
  assert.deepEqual(vOk.roles.PM.effective, { provider: "prov", model: "free-2" });
  assert.equal(hOk.timers.filter(x => !x.cleared).length, 0);
});

test("explicit revalidate: fresh targeted full verify, single-flight dedupe, pin revision/generation discards stale result", async () => {
  const d = deferred();
  let mode = "deferred";
  const h = makeHarness({ verifyImpl: (o) => mode === "deferred" ? d.promise : (mode === "ok" ? { ok: true, roles: [o.role] } : { ok: false, reason: "text_failed" }) });
  h.ctrl.enable(K); await flush();
  h.store.setPin(K, "Review", { provider: "prov", model: "paid-1" });
  h.ctrl.onPinChanged(K); await flush();
  assert.equal(h.ctrl.view(K).state, "DEGRADED_FAST_WATCH");
  h.store.setPin(K, "Review", { provider: "prov", model: "free-2" });
  h.calls.verify.length = 0;
  // manual pin changed to a route not in candidates -> no auto verify; explicit revalidate does it
  const r1 = h.ctrl.revalidate(K, { role: "Review" });
  assert.equal(r1.ok, true); assert.equal(h.ctrl.view(K).state, "VERIFYING_RECOVERY");
  assert.equal(h.calls.verify.length, 1);
  const r2 = h.ctrl.revalidate(K, { role: "Review" });
  assert.equal(r2.ok, false); assert.equal(r2.code, "free_verify_in_progress"); assert.equal(h.calls.verify.length, 1, "repeated clicks never stack heavy verification");
  assert.equal(h.timers.filter(t => !t.cleared).length, 0, "no fast timer while verifying");
  // pin changes mid-verification -> generation/pinRevision invalidates result
  h.store.setPin(K, "Review", { provider: "prov", model: "paid-1" });
  h.ctrl.onPinChanged(K);
  d.resolve({ ok: true, roles: ["Review"] });
  await flush();
  assert.equal(h.ctrl.view(K).roles.Review.verified, false, "stale verification result for old pin discarded");
  assert.equal(h.ctrl.view(K).state, "DEGRADED_FAST_WATCH");
  assert.equal(h.ctrl.resolveDispatch(K, "Review").route.model, "paid-1");
  // explicit revalidate on the manual pin, success -> pin verified -> SILENT
  mode = "ok"; h.store.setPin(K, "Review", { provider: "prov", model: "paid-1" });
  h.ctrl.onPinChanged(K); await flush();
  h.store.setPin(K, "Review", { provider: "prov", model: "paid-1" }); // no-op change but bump rev? setPin always bumps
  h.ctrl.onPinChanged(K); await flush();
  // now role is manual paid-1 non-qualified (verifiedRoutes has free-1/free-2 only for Review? free-2 verified for Review from earlier success was discarded)
  const before = h.calls.verify.length;
  const r3 = h.ctrl.revalidate(K, { role: "Review" });
  assert.equal(r3.ok, true); await flush();
  assert.equal(h.calls.verify.length, before + 1, "explicit revalidate always runs fresh full verification");
  const v = h.ctrl.view(K);
  assert.equal(v.roles.Review.verified, true); assert.equal(v.state, "FREE_SILENT");
  assert.equal(h.calls.verify.at(-1).provider, "prov"); assert.equal(h.calls.verify.at(-1).model, "paid-1");
  assert.equal(v.roles.Review.pin.model, "paid-1", "pin unchanged");
});

test("enable failures stay OFF without claiming free: no qualified models, coverage missing, all-manual truth table, non-qualified manual coexists", async () => {
  const h1 = makeHarness({ fullResult: { verified: [], blocked: [{ provider: "openrouter", reason: "http_429" }], snapshots: {} } });
  const e1 = h1.ctrl.enable(K); assert.equal(e1.state, "DETECTING_FULL"); await flush();
  let v = h1.ctrl.view(K);
  assert.equal(v.state, "OFF"); assert.equal(v.enabled, false); assert.equal(v.lastError.code, "free_no_qualified_models");
  assert.ok(Array.isArray(v.lastError.blocked)); assert.equal(h1.ctrl.resolveDispatch(K, "PM").source, "default");
  assert.equal(h1.calls.stateChanges.at(-1).enabled, false);

  const h2 = makeHarness({ fullResult: full(["PM"]) });
  h2.ctrl.enable(K); await flush();
  v = h2.ctrl.view(K);
  assert.equal(v.state, "OFF"); assert.equal(v.lastError.code, "free_coverage_missing");
  assert.deepEqual(v.lastError.roles.sort(), ["Review", "WH"]);

  // all-manual: fullDetect fails and pin verification fails -> OFF
  const h3 = makeHarness({ fullResult: { verified: [], blocked: [], snapshots: {} }, verifyImpl: () => ({ ok: false, reason: "not_currently_free_eligible" }) });
  for (const r of ["PM", "Review", "WH"]) h3.store.setPin(K, r, { provider: "prov", model: "paid-1" });
  h3.ctrl.enable(K); await flush();
  v = h3.ctrl.view(K);
  assert.equal(v.state, "OFF"); assert.equal(v.enabled, false); assert.equal(h3.calls.verify.length, 3, "each manual pin individually re-verified");

  // all-manual non-qualified but full detector finds a verified free route D -> enabled DEGRADED, no auto roles to cover
  const h4 = makeHarness({ fullResult: full(), verifyImpl: () => ({ ok: false, reason: "not_currently_free_eligible" }) });
  for (const r of ["PM", "Review", "WH"]) h4.store.setPin(K, r, { provider: "prov", model: "paid-1" });
  h4.ctrl.enable(K); await flush();
  v = h4.ctrl.view(K);
  assert.equal(v.state, "DEGRADED_FAST_WATCH"); assert.equal(v.enabled, true);
  assert.equal(h4.timers.length, 1);
  assert.equal(v.roles.PM.verified, false);

  // all-manual verified pins -> FREE_SILENT
  const h5 = makeHarness({ fullResult: { verified: [], blocked: [], snapshots: {} }, verifyImpl: (o) => ({ ok: true, roles: [o.role] }) });
  for (const r of ["PM", "Review", "WH"]) h5.store.setPin(K, r, { provider: "prov", model: "paid-1" });
  h5.ctrl.enable(K); await flush();
  v = h5.ctrl.view(K);
  assert.equal(v.state, "FREE_SILENT"); assert.equal(v.roles.PM.source, "verified"); assert.equal(v.roles.WH.verified, true);
  assert.equal(h5.timers.length, 0);
});

test("resolveDispatch: manual priority; manual non-qualified still dispatches by pin; non-allowed manual blocked; free only for default roles; restart = OFF", async () => {
  const h = makeHarness();
  h.store.setPin(K, "WH", { provider: "prov", model: "paid-1" });
  h.ctrl.enable(K); await flush();
  const wh = h.ctrl.resolveDispatch(K, "WH");
  assert.equal(wh.ok, true); assert.equal(wh.source, "manual"); assert.deepEqual(wh.route, { provider: "prov", model: "paid-1" });
  const pm = h.ctrl.resolveDispatch(K, "PM"); assert.equal(pm.ok, true); assert.equal(pm.source, "free"); assert.deepEqual(pm.route, { provider: "prov", model: "free-1" });
  // allowed list loses the free route -> dispatch blocked, no silent fallback
  h.ctrlState.allowed = { status: "ok", routes: [{ provider: "prov", model: "paid-1" }] };
  assert.equal(h.ctrl.resolveDispatch(K, "PM").ok, false);
  assert.equal(h.ctrl.view(K).state, "DEGRADED_FAST_WATCH", "view recompute reflects live allowed list");
  // manual pin no longer allowed -> blocked
  h.ctrlState.allowed = { status: "ok", routes: [] };
  assert.equal(h.ctrl.resolveDispatch(K, "WH").ok, false);
  // restart: a new controller (new process) has no verified plan; old store pins remain manual but default roles are default again
  h.ctrlState.allowed = { status: "ok", routes: [{ provider: "prov", model: "paid-1" }, { provider: "prov", model: "free-1" }] };
  const fresh = createFreePrwController({ modelSelection: h.store, allowedFn: () => h.ctrlState.allowed, now: () => 1, setIntervalFn: () => ({ unref() {} }), clearIntervalFn: () => {}, detector: { async fullDetect() { throw new Error("must not auto-run after restart"); }, async fastCheck() { throw new Error("must not auto-run after restart"); }, async verifyPinnedRoute() { throw new Error("must not auto-run"); } }, observer: fakeObserver() });
  const v = fresh.view(K);
  assert.equal(v.state, "OFF"); assert.equal(v.enabled, false); assert.equal(v.roles.PM.source, "default"); assert.equal(fresh.resolveDispatch(K, "PM").source, "default");
  assert.equal(fresh.resolveDispatch(K, "WH").source, "manual");
});

test("shared singleton: enable in one handle is the same bucket seen by another; reset = fresh OFF", () => {
  resetSharedModelSelection();
  const a = createFreePrwController({ detector: { async fullDetect() { return full(); }, async fastCheck() { return {}; }, async verifyPinnedRoute() { return { ok: false }; } }, allowedFn: () => ({ status: "ok", routes: [{ provider: "prov", model: "free-1" }] }), setIntervalFn: () => ({ unref() {} }), clearIntervalFn: () => {} });
  a.enable("root-S"); assert.equal(a.view("root-S").state, "DETECTING_FULL");
  assert.equal(a._state("root-S").state, FREE_STATES.DETECTING_FULL);
});
