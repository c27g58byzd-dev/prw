// Paid fallback backend tests (fake detector/fetch only; never calls a real model).
// Covers: first snapshot never auto-changed, user-only API set, single route (no chaining), manual pin > verified free > paid fallback,
// free-unavailable/429/timeout/403 invalidation -> next new dispatch uses paid fallback, no verified-free contamination, recovery,
// in-flight children not hot-swapped, Lead never written, local logger.log/run-record outlet, Host API wiring and consent gate.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { createFreePrwController } from "../lib/prw-free-prw.mjs";
import { createModelSelectionStore, modelsView } from "../lib/prw-model-selection.mjs";
import { createPaidFallbackStore } from "../lib/prw-paid-fallback.mjs";
import { createDelegateTool } from "../lib/prw-delegate-tool.mjs";
import { ROLE_TABLE } from "../lib/prw-role-table.mjs";
import { TERMS_VERSION, TERMS_HASH } from "../lib/prw-terms.mjs";
import { acceptConsent } from "../lib/prw-consent.mjs";

const tick = () => new Promise((r) => setImmediate(r));
async function flush(n = 8) { for (let i = 0; i < n; i++) await tick(); }
const deferred = () => { let resolve, reject; const promise = new Promise((res, rej) => { resolve = res; reject = rej; }); return { promise, resolve, reject }; };
const sha = (file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const tmpDir = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const K = "root-K";
const R = (model, provider = "prov") => ({ provider, model });
const full = (roles = ["PM", "Review", "WH"], model = "free-1") => ({ verified: [{ provider: "prov", model, roles }], blocked: [], snapshots: { providers: {} }, durationMs: 5 });

function fakeObserver() {
  return {
    lead: { route: { provider: "prov", model: "lead-paid" }, at: 1, source: "model.current" },
    children: { PM: [], Review: [], WH: [] },
    assigned: [],
    snapshot() { return { lead: this.lead, children: { PM: [...this.children.PM], Review: [...this.children.Review], WH: [...this.children.WH] } }; },
    setAssigned(childId, a) { this.assigned.push({ childId, ...a }); },
  };
}

const ALLOWED = { status: "ok", routes: [R("free-1"), R("free-2"), R("paid-1"), R("lead-paid"), R("lead-next")] };

function makeHarness({ fullResult, verifyImpl, fastResult, allowed = ALLOWED, paid = true, paidFile = null, paidRoute = R("lead-paid"), observer = fakeObserver(), onLog = null } = {}) {
  const store = createModelSelectionStore();
  let nowMs = 1_700_000_000_000;
  const timers = [];
  const logs = [];
  const calls = { full: 0, fast: 0, verify: [], stateChanges: [] };
  const ctrlState = { allowed: JSON.parse(JSON.stringify(allowed)) };
  let currentRoute = paidRoute ? { ...paidRoute } : null;
  const file = paidFile ?? path.join(tmpDir("prw-paid-"), "paid-fallback.json");
  const paidStore = paid ? createPaidFallbackStore({ file, now: () => nowMs, getCurrentRoute: () => currentRoute }) : null;
  const detector = {
    async fullDetect(opts) { calls.full += 1; calls.fullOpts = opts; const r = typeof fullResult === "function" ? fullResult(opts) : fullResult; return r ?? full(); },
    async fastCheck(opts) { calls.fast += 1; calls.fastOpts = opts; const r = typeof fastResult === "function" ? fastResult(opts) : fastResult; return r ?? { results: { prov: { status: "candidate", candidates: [] } }, candidates: [{ provider: "prov", model: "free-2", parametersB: 120, probe: { state: "ok" } }], anyUnknown: false, durationMs: 3 }; },
    async verifyPinnedRoute(opts) { calls.verify.push({ ...opts }); if (verifyImpl) return verifyImpl(opts); const ok = opts.model === "free-1" || opts.model === "free-2"; return { ok, roles: ok ? [opts.role] : [], reason: ok ? null : "not_currently_free_eligible", provider: opts.provider, model: opts.model }; },
  };
  const ctrl = createFreePrwController({
    modelSelection: store, allowedFn: () => ctrlState.allowed, observer, paidFallback: paidStore,
    now: () => nowMs, setIntervalFn: (fn, ms) => { const t = { fn, ms, unref() {}, cleared: false }; timers.push(t); return t; },
    clearIntervalFn: (t) => { if (t) t.cleared = true; }, detector, fastIntervalMs: 300000, cooldownMs: 600000,
    snapshotDir: null, onStateChange: (k, ev) => calls.stateChanges.push({ k, ...ev }),
    onLog: (k, e) => { logs.push({ k, ...e }); if (onLog) onLog(k, e); },
  });
  return {
    ctrl, store, timers, calls, observer, ctrlState, paidStore, paidFile: file, logs, advance(ms) { nowMs += ms; }, now: () => nowMs,
    activeTimers: () => timers.filter(t => !t.cleared), setCurrentRoute(r) { currentRoute = r; }, hash: () => (fs.existsSync(file) ? sha(file) : null),
  };
}

// ---------------- persisted store ----------------
test("paid fallback store: first snapshot persisted once; never auto-changed by later model changes; view/peek never writes", () => {
  const dir = tmpDir("prw-paid-store-");
  const file = path.join(dir, "paid-fallback.json");
  let route = R("lead-paid");
  const st = createPaidFallbackStore({ file, now: () => 1700000000000, getCurrentRoute: () => route });
  // missing file: peek does not write; ensure without a route does not write/guess
  assert.equal(st.peek().state, "missing"); assert.equal(fs.existsSync(file), false);
  const none = createPaidFallbackStore({ file, now: () => 1700000000000, getCurrentRoute: () => null });
  assert.equal(none.ensureInitialized(K).reason, "initial_route_unavailable"); assert.equal(fs.existsSync(file), false);
  // first initialization snapshots current Lead route
  const first = st.ensureInitialized(K);
  assert.equal(first.state, "ready"); assert.deepEqual(first.route, R("lead-paid")); assert.equal(first.source, "initial_lead_route");
  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.deepEqual(Object.keys(raw).sort(), ["initializedAt", "route", "schemaVersion", "source", "updatedAt"].sort());
  assert.equal(JSON.stringify(raw).includes("token"), false); assert.equal(JSON.stringify(raw).includes("key"), false);
  const hash1 = sha(file);
  // later model changes / defaults / detection / failures never rewrite it
  route = R("lead-next");
  const again = st.ensureInitialized(K);
  assert.deepEqual(again.route, R("lead-paid"));
  assert.equal(sha(file), hash1);
  const other = createPaidFallbackStore({ file, now: () => 1800000000000, getCurrentRoute: () => R("lead-next") });
  assert.deepEqual(other.ensureInitialized("root-other").route, R("lead-paid"), "existing file wins; no overwrite by another root");
  assert.equal(sha(file), hash1);
  // read-only BOM/whitespace tolerance
  fs.writeFileSync(file, "\uFEFF" + JSON.stringify(raw) + "\r\n", "utf8");
  assert.deepEqual(st.peek().route, R("lead-paid"));
});

test("paid fallback store: corrupt file is never overwritten by initialize; only explicit user set repairs it; invalid route rejected", () => {
  const dir = tmpDir("prw-paid-store-");
  const file = path.join(dir, "paid-fallback.json");
  fs.writeFileSync(file, "{broken");
  const before = sha(file);
  const st = createPaidFallbackStore({ file, now: () => 1700000000000, getCurrentRoute: () => R("lead-paid") });
  const cur = st.ensureInitialized(K);
  assert.equal(cur.state, "corrupt"); assert.equal(cur.error, "paid_fallback_state_corrupt"); assert.equal(sha(file), before, "corrupt state untouched");
  assert.throws(() => st.set({ provider: "", model: "x" }), (e) => e.code === "model_route_invalid");
  assert.equal(sha(file), before, "invalid user set does not touch file");
  const fixed = st.set(R("paid-1"));
  assert.equal(fixed.state, "ready"); assert.deepEqual(fixed.route, R("paid-1")); assert.equal(fixed.source, "user");
  assert.notEqual(sha(file), before);
  const doc = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.deepEqual(doc.route, R("paid-1")); assert.equal(doc.source, "user");
  const t1 = doc.initializedAt;
  const set2 = st.set(R("lead-next"));
  assert.deepEqual(set2.route, R("lead-next")); assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).initializedAt, t1, "user re-set keeps initializedAt");
  // unsupported schema also corrupt & protected
  fs.writeFileSync(file, JSON.stringify({ schemaVersion: 9, route: R("lead-paid") }), "utf8");
  const h = sha(file);
  assert.equal(st.ensureInitialized(K).state, "corrupt"); assert.equal(sha(file), h);
});

// ---------------- controller ----------------
test("resolveDispatch priority: manual pin > verified free > saved paid fallback; OFF never uses paid; view/logs are honest and never mark paid as free", async () => {
  const seenLogs = [];
  const h = makeHarness({ onLog: (k, e) => seenLogs.push(e) });
  let v = h.ctrl.view(K);
  assert.equal(v.state, "OFF"); assert.equal(v.paidFallback.state, "missing"); assert.equal(fs.existsSync(h.paidFile), false, "view never creates the snapshot");
  assert.equal(h.ctrl.resolveDispatch(K, "PM").source, "default");
  h.ctrl.enable(K); await flush();
  v = h.ctrl.view(K);
  assert.equal(v.state, "FREE_SILENT"); assert.equal(v.paidFallback.active, false); assert.equal(v.paidFallback.configured, true);
  assert.deepEqual(v.paidFallback.route, R("lead-paid"));
  assert.equal(fs.existsSync(h.paidFile), true, "enable (live root) performs the first snapshot");
  assert.equal(h.ctrl.resolveDispatch(K, "PM").source, "free");
  // manual pin wins and is never replaced by the paid fallback
  h.store.setPin(K, "Review", R("paid-1")); h.ctrl.onPinChanged(K); await flush();
  assert.equal(h.ctrl.view(K).state, "DEGRADED_FAST_WATCH");
  const rv = h.ctrl.resolveDispatch(K, "Review");
  assert.equal(rv.source, "manual"); assert.deepEqual(rv.route, R("paid-1"));
  // free route disappears from live allowedModels -> next new dispatch uses the saved paid fallback (may charge)
  const hash1 = h.hash();
  h.advance(1000); h.setCurrentRoute(R("lead-next")); // Lead model change must not rewrite the snapshot
  h.ctrlState.allowed = { status: "ok", routes: [R("paid-1"), R("lead-paid"), R("lead-next")] };
  const dec = h.ctrl.resolveDispatch(K, "PM");
  assert.equal(dec.ok, true); assert.equal(dec.source, "paid_fallback"); assert.deepEqual(dec.route, R("lead-paid"));
  assert.equal(dec.verified, false); assert.equal(dec.paid, true); assert.equal(dec.paidFallback, true); assert.equal(dec.freePrw, true);
  v = h.ctrl.view(K);
  assert.equal(v.state, "DEGRADED_FAST_WATCH"); assert.equal(v.paidFallback.active, true); assert.equal(v.paidFallback.label.includes("Paid fallback (may incur charges)"), true);
  assert.ok(v.label.includes("Paid fallback (may incur charges)"));
  assert.equal(v.roles.PM.source, "paid_fallback"); assert.equal(v.roles.PM.verified, false); assert.equal(v.roles.PM.paidFallback, true);
  assert.deepEqual(v.roles.PM.effective, R("lead-paid"));
  assert.ok(v.roles.PM.note.includes("Paid fallback") && v.roles.PM.note.includes("may incur charges"));
  assert.equal(v.verifiedRoutes.some(x => x.model === "lead-paid"), false, "paid route never enters verifiedRoutes");
  assert.ok(v.logs.some(l => l.event === "paid_fallback_dispatch" && l.detail.role === "PM" && l.detail.model === "lead-paid"));
  assert.ok(seenLogs.some(l => l.event === "paid_fallback_dispatch"));
  assert.equal(v.roles.Review.source, "manual", "manual pin still wins"); assert.equal(v.roles.Review.verified, false);
  assert.equal(h.hash(), hash1, "dispatch/view/model change never rewrite the snapshot");
  // OFF: never falls back to paid; default native behavior
  h.ctrl.disable(K);
  const offDec = h.ctrl.resolveDispatch(K, "PM");
  assert.equal(offDec.source, "default"); assert.equal(offDec.route, null);
  assert.equal(h.ctrl.view(K).paidFallback.active, false);
  assert.equal(h.hash(), hash1);
});

test("full detection without qualified free or with partial coverage stays enabled via paid fallback (may charge), exposes free failure reason, keeps 300s fast watch; unavailable/corrupt paid still fails OFF", async () => {
  const h = makeHarness({ fullResult: { verified: [], blocked: [{ provider: "prov", reason: "http_429" }], snapshots: {} } });
  const en = h.ctrl.enable(K); assert.equal(en.state, "DETECTING_FULL");
  await flush();
  let v = h.ctrl.view(K);
  assert.equal(v.state, "DEGRADED_FAST_WATCH"); assert.equal(v.enabled, true); assert.equal(v.lastError, null, "enabled degraded is not reported as failed enable");
  assert.equal(v.paidFallback.active, true); assert.equal(v.paidFallback.configured, true); assert.deepEqual(v.paidFallback.route, R("lead-paid"));
  assert.equal(v.paidFallback.reason.code, "free_no_qualified_models"); assert.ok(v.paidFallback.reason.message.includes("no qualified free model"));
  assert.equal(v.paidFallback.reason.roles.length, 3);
  assert.equal(v.roles.PM.source, "paid_fallback"); assert.equal(v.roles.PM.verified, false); assert.deepEqual(v.roles.PM.effective, R("lead-paid"));
  assert.deepEqual(v.verifiedRoutes, []);
  assert.equal(h.timers.filter(t => t.ms === 300000 && !t.cleared).length, 1, "degraded fast-watch timer armed");
  assert.equal(h.ctrl.resolveDispatch(K, "Review").source, "paid_fallback");
  assert.ok(v.logs.some(l => l.event === "paid_fallback_enabled" && l.detail.code === "free_no_qualified_models"));
  assert.equal(h.calls.stateChanges.at(-1).enabled, true);

  // partial coverage: PM keeps verified free, other auto roles use paid fallback
  const hp = makeHarness({ fullResult: full(["PM"]) });
  hp.ctrl.enable(K); await flush();
  v = hp.ctrl.view(K);
  assert.equal(v.state, "DEGRADED_FAST_WATCH"); assert.equal(v.paidFallback.active, true);
  assert.equal(v.roles.PM.source, "free"); assert.equal(v.roles.PM.verified, true);
  assert.equal(v.roles.Review.source, "paid_fallback"); assert.equal(v.roles.WH.source, "paid_fallback");
  assert.equal(hp.ctrl.resolveDispatch(K, "PM").source, "free");
  assert.equal(hp.ctrl.resolveDispatch(K, "Review").source, "paid_fallback");
  assert.deepEqual(v.verifiedRoutes.map(x => [x.model, x.roles]), [["free-1", ["PM"]]], "only the really verified subset is recorded");

  // corrupt snapshot: not overwritten, unavailable -> old fail-OFF behavior with explicit error
  const dir = tmpDir("prw-paid-corrupt-");
  const cf = path.join(dir, "paid-fallback.json"); fs.writeFileSync(cf, "{broken");
  const ch = sha(cf);
  const hc = makeHarness({ fullResult: { verified: [], blocked: [], snapshots: {} }, paidFile: cf });
  hc.ctrl.enable(K); await flush();
  v = hc.ctrl.view(K);
  assert.equal(v.state, "OFF"); assert.equal(v.enabled, false); assert.equal(v.lastError.code, "free_no_qualified_models");
  assert.equal(v.paidFallback.state, "corrupt"); assert.equal(v.paidFallback.active, false); assert.ok(v.paidFallback.label.includes("corrupted"));
  assert.equal(sha(cf), ch, "corrupt snapshot never rewritten by detection/failure");
  assert.equal(hc.ctrl.resolveDispatch(K, "PM").source, "default");

  // no paid store at all (legacy/compat): old fail-OFF unchanged
  const hn = makeHarness({ fullResult: { verified: [], blocked: [], snapshots: {} }, paid: false });
  hn.ctrl.enable(K); await flush();
  assert.equal(hn.ctrl.view(K).state, "OFF"); assert.equal(hn.ctrl.view(K).lastError.code, "free_no_qualified_models");
});

test("DETECTING_FULL and VERIFYING_RECOVERY dispatch new auto roles via paid fallback (no waiting), note says paid/may-charge (never blocked); verified free still wins once granted", async () => {
  const d = deferred();
  const h = makeHarness({ fullResult: () => d.promise });
  h.ctrl.enable(K); await flush(2);
  let v = h.ctrl.view(K);
  assert.equal(v.state, "DETECTING_FULL");
  assert.equal(v.roles.PM.source, "paid_fallback"); assert.equal(v.roles.PM.verified, false);
  assert.ok(v.roles.PM.note.includes("Paid fallback") && v.roles.PM.note.includes("may incur charges"));
  assert.ok(!v.roles.PM.note.includes("暂被阻止"));
  const dec = h.ctrl.resolveDispatch(K, "PM");
  assert.equal(dec.ok, true); assert.equal(dec.source, "paid_fallback");
  d.resolve(full()); await flush();
  v = h.ctrl.view(K);
  assert.equal(v.state, "FREE_SILENT"); assert.equal(v.paidFallback.active, false); assert.equal(h.ctrl.resolveDispatch(K, "PM").source, "free");

  // VERIFYING_RECOVERY: full detect found no free -> paid fallback; fast candidate triggers full re-verify (deferred)
  const dv = deferred();
  const hv = makeHarness({ fullResult: { verified: [], blocked: [{ provider: "prov", reason: "http_429" }], snapshots: {} }, verifyImpl: () => dv.promise });
  hv.ctrl.enable(K); await flush();
  assert.equal(hv.ctrl.view(K).state, "DEGRADED_FAST_WATCH");
  hv.timers.find(t => t.ms === 300000 && !t.cleared).fn(); await flush(2);
  v = hv.ctrl.view(K);
  assert.equal(v.state, "VERIFYING_RECOVERY"); assert.equal(hv.calls.verify.length, 1); assert.equal(hv.calls.verify[0].model, "free-2");
  assert.equal(v.roles.PM.source, "paid_fallback"); assert.ok(v.roles.PM.note.includes("Paid fallback (may incur charges)")); assert.ok(!v.roles.PM.note.includes("暂被阻止"));
  assert.equal(hv.ctrl.resolveDispatch(K, "PM").source, "paid_fallback", "new dispatch does not wait for recovery verification");
  dv.resolve({ ok: true, roles: ["PM"] }); await flush();
  v = hv.ctrl.view(K);
  assert.equal(v.roles.PM.source, "free"); assert.deepEqual(v.roles.PM.effective, R("free-2"));
  assert.equal(hv.ctrl.resolveDispatch(K, "PM").source, "free", "new dispatch switches back to verified free");
  assert.equal(hv.ctrl.resolveDispatch(K, "Review").source, "paid_fallback", "unverified roles still use paid fallback");
  assert.equal(v.state, "DEGRADED_FAST_WATCH");
});

test("free route failure (429/403/timeout) invalidates only that role's verified free route -> next dispatch paid; other roles stay free; recovery returns new dispatches to free; in-flight paid child is not hot-swapped", async () => {
  const h = makeHarness();
  h.ctrl.enable(K); await flush();
  assert.equal(h.ctrl.view(K).state, "FREE_SILENT");
  for (const [cls, status] of [["rate_limit", 429], ["auth", 403], ["timeout", 408]]) {
    assert.equal(h.ctrl.onChildFailure({ rootId: K, role: "PM", route: R("free-1"), errorClass: cls, httpStatus: status }), true, cls);
  }
  let v = h.ctrl.view(K);
  assert.equal(v.state, "DEGRADED_FAST_WATCH"); assert.ok(v.invalidated.includes("PM|prov|free-1"));
  assert.equal(v.lastFreeFailure.role, "PM"); assert.equal(v.lastFreeFailure.errorClass, "timeout");
  assert.equal(v.roles.PM.verified, false); assert.equal(v.roles.PM.source, "paid_fallback"); assert.deepEqual(v.roles.PM.effective, R("lead-paid"));
  assert.equal(v.paidFallback.active, true);
  assert.equal(h.ctrl.resolveDispatch(K, "PM").source, "paid_fallback");
  assert.equal(h.ctrl.resolveDispatch(K, "Review").source, "free");
  assert.equal(h.ctrl.resolveDispatch(K, "WH").source, "free");
  assert.equal(h.timers.filter(t => t.ms === 300000 && !t.cleared).length, 1);

  // a paid fallback child is in flight -> state must stay DEGRADED even after free is re-verified, but new PM dispatches already use free
  const inFlightAssigned = { provider: "prov", model: "lead-paid", source: "paid_fallback" };
  h.observer.children.PM.push({ agentId: "c-paid", route: R("lead-paid"), assigned: inFlightAssigned, source: "pre-step" });
  h.ctrl.onObserved({ rootId: K, role: "PM", route: R("lead-paid"), assigned: inFlightAssigned });
  h.timers.find(t => t.ms === 300000 && !t.cleared).fn(); await flush();
  assert.equal(h.calls.verify.at(-1).model, "free-2"); assert.equal(h.calls.verify.at(-1).role, "PM");
  v = h.ctrl.view(K);
  assert.equal(v.roles.PM.source, "free"); assert.deepEqual(v.roles.PM.effective, R("free-2")); assert.equal(v.roles.PM.verified, true);
  assert.equal(v.state, "DEGRADED_FAST_WATCH", "in-flight non-qualified (paid) child keeps degraded state");
  assert.equal(v.paidFallback.active, false);
  const pm = h.ctrl.resolveDispatch(K, "PM");
  assert.equal(pm.source, "free"); assert.deepEqual(pm.route, R("free-2"), "new dispatch already switched back to verified free");
  assert.equal(pm.verified, true);
  h.observer.children.PM.length = 0; h.ctrl.onChildDisposed({ rootId: K, role: "PM" });
  v = h.ctrl.view(K);
  assert.equal(v.state, "FREE_SILENT"); assert.equal(h.activeTimers().length, 0);
});

test("M1: paid child dispatched before free recovery stays non-qualified; after free re-verify its failure is recorded as paid_fallback_failed (never free_route_failed) and never invalidates free; source resolves from observer assigned via childId", async () => {
  const h = makeHarness();
  h.ctrl.enable(K); await flush();
  h.ctrl.onChildFailure({ rootId: K, role: "PM", route: R("free-1"), source: "free", errorClass: "rate_limit", httpStatus: 429 });
  assert.equal(h.ctrl.resolveDispatch(K, "PM").source, "paid_fallback");
  const assigned = { provider: "prov", model: "lead-paid", source: "paid_fallback" };
  h.observer.children.PM.push({ agentId: "c-paid", route: R("lead-paid"), assigned, source: "pre-step" });
  h.ctrl.onObserved({ rootId: K, role: "PM", route: R("lead-paid"), assigned });
  h.timers.find(t => t.ms === 300000 && !t.cleared).fn(); await flush();
  let v = h.ctrl.view(K);
  assert.equal(v.roles.PM.source, "free"); assert.deepEqual(v.roles.PM.effective, R("free-2")); assert.equal(v.roles.PM.verified, true);
  assert.equal(v.state, "DEGRADED_FAST_WATCH");
  // Host passes source directly; a childId-only caller resolves the paid source from the observer assigned record.
  assert.equal(h.ctrl.onChildFailure({ rootId: K, role: "PM", route: R("lead-paid"), source: "paid_fallback", errorClass: "rate_limit", httpStatus: 429 }), true);
  assert.equal(h.ctrl.onChildFailure({ rootId: K, role: "PM", route: R("lead-paid"), childId: "c-paid", errorClass: "timeout", httpStatus: 408 }), true);
  v = h.ctrl.view(K);
  assert.equal(v.paidFallback.lastFailure.model, "lead-paid"); assert.equal(v.paidFallback.lastFailure.errorClass, "timeout");
  assert.ok(v.logs.some(l => l.event === "paid_fallback_failed" && l.detail.source === "paid_fallback"));
  assert.ok(!v.logs.some(l => l.event === "free_route_failed" && l.detail.model === "lead-paid"));
  assert.ok(v.invalidated.includes("PM|prov|free-1"), "the original free-1 failure stays marked");
  assert.ok(!v.invalidated.includes("PM|prov|free-2"), "freshly verified free-2 is not invalidated by the paid child's failure");
  assert.equal(v.roles.PM.verified, true); assert.equal(v.roles.PM.source, "free");
  assert.equal(v.state, "DEGRADED_FAST_WATCH", "paid child still in flight keeps the degraded state");
  assert.equal(h.ctrl.resolveDispatch(K, "PM").source, "free");
  h.observer.children.PM.length = 0; h.ctrl.onChildDisposed({ rootId: K, role: "PM" });
  assert.equal(h.ctrl.view(K).state, "FREE_SILENT"); assert.equal(h.activeTimers().length, 0);
});

test("M1 overlap: paid fallback route identical to a verified free route; in-flight paid child keeps DEGRADED (new dispatch free) until dispose; its failure is paid_fallback_failed and never invalidates the identical free route", async () => {
  const h = makeHarness({
    paidRoute: R("free-1"),
    fastResult: { results: { prov: { status: "candidate", candidates: [] } }, candidates: [{ provider: "prov", model: "free-1", parametersB: 120, probe: { state: "ok" } }], anyUnknown: false, durationMs: 1 },
  });
  h.ctrl.enable(K); await flush();
  assert.equal(h.ctrl.view(K).state, "FREE_SILENT");
  assert.deepEqual(h.ctrl.view(K).paidFallback.route, R("free-1"), "first snapshot may legally equal the current Lead route/free route");
  assert.equal(h.ctrl.resolveDispatch(K, "PM").source, "free", "verified free wins over paid fallback for new dispatch");
  // free route fails: PM next dispatch uses the saved paid fallback, which happens to be the identical route
  h.ctrl.onChildFailure({ rootId: K, role: "PM", route: R("free-1"), source: "free", errorClass: "rate_limit", httpStatus: 429 });
  const paidDec = h.ctrl.resolveDispatch(K, "PM");
  assert.equal(paidDec.source, "paid_fallback"); assert.deepEqual(paidDec.route, R("free-1")); assert.equal(paidDec.verified, false);
  const assigned = { provider: "prov", model: "free-1", source: "paid_fallback" };
  h.observer.children.PM.push({ agentId: "c-paid", route: R("free-1"), assigned, source: "pre-step" });
  h.ctrl.onObserved({ rootId: K, role: "PM", route: R("free-1"), assigned });
  assert.equal(h.ctrl.view(K).state, "DEGRADED_FAST_WATCH");
  // fast tick auto-verifies PM on the SAME route free-1 -> route becomes verified free while the paid child is still in flight
  h.timers.find(t => t.ms === 300000 && !t.cleared).fn(); await flush();
  assert.equal(h.calls.verify.at(-1).model, "free-1"); assert.equal(h.calls.verify.at(-1).role, "PM");
  let v = h.ctrl.view(K);
  assert.ok(!v.invalidated.includes("PM|prov|free-1"), "fresh verification clears the invalidation");
  assert.equal(v.roles.PM.source, "free"); assert.equal(v.roles.PM.verified, true);
  assert.equal(v.state, "DEGRADED_FAST_WATCH", "in-flight paid child is non-qualified by dispatch source, not by route verification");
  assert.equal(v.paidFallback.active, false);
  assert.equal(h.ctrl.resolveDispatch(K, "PM").source, "free", "new dispatch switches back to verified free");
  // the in-flight paid child now fails on the identical route: recorded as paid failure, never free_route_failed, no invalidation
  const logsBefore = v.logs.length;
  assert.equal(h.ctrl.onChildFailure({ rootId: K, role: "PM", route: R("free-1"), source: "paid_fallback", errorClass: "rate_limit", httpStatus: 429 }), true);
  v = h.ctrl.view(K);
  assert.ok(v.logs.slice(logsBefore).some(l => l.event === "paid_fallback_failed" && l.detail.source === "paid_fallback"));
  assert.ok(!v.logs.slice(logsBefore).some(l => l.event === "free_route_failed"));
  assert.ok(!v.invalidated.includes("PM|prov|free-1"));
  assert.equal(v.roles.PM.verified, true); assert.equal(v.roles.PM.source, "free");
  assert.equal(v.state, "DEGRADED_FAST_WATCH");
  assert.equal(h.ctrl.resolveDispatch(K, "PM").source, "free");
  // dispose the paid child -> FREE_SILENT
  h.observer.children.PM.length = 0; h.ctrl.onChildDisposed({ rootId: K, role: "PM" });
  v = h.ctrl.view(K);
  assert.equal(v.state, "FREE_SILENT"); assert.equal(h.activeTimers().length, 0);
});

test("paid fallback failure is recorded honestly, never chains to another paid model, never rewrites the snapshot; manual pins (verified free or not) keep priority and are not auto-switched to paid", async () => {
  // paid route failure: no chain, snapshot unchanged
  const h = makeHarness();
  h.ctrl.enable(K); await flush();
  onFail: {
    h.ctrl.onChildFailure({ rootId: K, role: "PM", route: R("free-1"), errorClass: "rate_limit", httpStatus: 429 });
    assert.equal(h.ctrl.resolveDispatch(K, "PM").source, "paid_fallback");
    const before = h.hash();
    assert.equal(h.ctrl.onChildFailure({ rootId: K, role: "PM", route: R("lead-paid"), errorClass: "timeout", httpStatus: 408 }), true);
    const v = h.ctrl.view(K);
    assert.equal(v.paidFallback.lastFailure.role, "PM"); assert.equal(v.paidFallback.lastFailure.message, "Paid fallback failed; other paid models are not tried automatically");
    assert.equal(v.paidFallback.lastFailure.model, "lead-paid");
    assert.ok(v.logs.some(l => l.event === "paid_fallback_failed"));
    assert.equal(h.hash(), before, "failure never rewrites the saved paid route");
    // allowed contains paid-1 as another paid option, but PRW keeps using ONLY the saved single route
    const again = h.ctrl.resolveDispatch(K, "PM");
    assert.equal(again.source, "paid_fallback"); assert.deepEqual(again.route, R("lead-paid"));
  }
  // manual non-qualified pin: pin wins; its failure is not treated as a verified free failure and never switches to paid
  const hm = makeHarness();
  hm.ctrl.enable(K); await flush();
  hm.store.setPin(K, "PM", R("paid-1")); hm.ctrl.onPinChanged(K); await flush();
  const beforeM = hm.hash();
  assert.equal(hm.ctrl.resolveDispatch(K, "PM").source, "manual");
  assert.equal(hm.ctrl.onChildFailure({ rootId: K, role: "PM", route: R("paid-1"), errorClass: "rate_limit", httpStatus: 429 }), false);
  const dm = hm.ctrl.resolveDispatch(K, "PM");
  assert.equal(dm.source, "manual"); assert.deepEqual(dm.route, R("paid-1"));
  assert.equal(hm.hash(), beforeM);
  // manually pinned VERIFIED free route fails -> no longer verified/degraded, but the manual pin still dispatches (not paid)
  const hf = makeHarness();
  hf.ctrl.enable(K); await flush();
  hf.store.setPin(K, "WH", R("free-1")); hf.ctrl.onPinChanged(K); await flush();
  let v = hf.ctrl.view(K);
  assert.equal(v.roles.WH.verified, true); assert.equal(v.roles.WH.source, "verified"); assert.equal(v.state, "FREE_SILENT");
  assert.equal(hf.ctrl.onChildFailure({ rootId: K, role: "WH", route: R("free-1"), errorClass: "auth", httpStatus: 403 }), true);
  v = hf.ctrl.view(K);
  assert.equal(v.roles.WH.verified, false); assert.equal(v.roles.WH.source, "manual"); assert.equal(v.state, "DEGRADED_FAST_WATCH");
  const dw = hf.ctrl.resolveDispatch(K, "WH");
  assert.equal(dw.source, "manual"); assert.deepEqual(dw.route, R("free-1")); assert.equal(dw.verified, false, "never switched to paid fallback");
  // tool errors / unknown / aborted classes do not invalidate the verified free plan
  const hx = makeHarness();
  hx.ctrl.enable(K); await flush();
  assert.equal(hx.ctrl.onChildFailure({ rootId: K, role: "PM", route: R("free-1"), errorClass: "rate_limit", toolError: true }), false);
  assert.equal(hx.ctrl.onChildFailure({ rootId: K, role: "PM", route: R("free-1"), errorClass: "unknown" }), false);
  assert.equal(hx.ctrl.onChildFailure({ rootId: K, role: "PM", route: R("free-1"), errorClass: "aborted" }), false);
  assert.equal(hx.ctrl.view(K).state, "FREE_SILENT");
});

test("FREE_SILENT semantics preserved: non-qualified manual pin keeps DEGRADED even when all auto roles have verified free; corrupt/missing paid never blocks free; allowed shrink blocks with honest code and never rewrites file", async () => {
  // manual non-qualified pin + auto roles verified free -> still DEGRADED (never claims all-free)
  const h = makeHarness();
  h.ctrl.enable(K); await flush();
  h.store.setPin(K, "Review", R("paid-1")); h.ctrl.onPinChanged(K); await flush();
  let v = h.ctrl.view(K);
  assert.equal(v.state, "DEGRADED_FAST_WATCH"); assert.equal(v.roles.PM.source, "free"); assert.equal(v.roles.WH.source, "free"); assert.equal(v.roles.Review.source, "manual");
  assert.equal(h.timers.filter(t => t.ms === 300000 && !t.cleared).length, 1);
  h.ctrl.onChildDisposed({ rootId: K, role: "Review" }); h.ctrl.recompute(K);
  assert.equal(h.ctrl.view(K).state, "DEGRADED_FAST_WATCH", "non-qualified manual pin is bad => never FREE_SILENT");
  assert.equal(h.ctrl.resolveDispatch(K, "Review").source, "manual");

  // snapshot exists but its route is removed from live allowedModels -> new dispatch blocked with PAID_FALLBACK_UNAVAILABLE; file untouched
  const h2 = makeHarness({ fullResult: { verified: [], blocked: [], snapshots: {} } });
  h2.ctrl.enable(K); await flush();
  const hash2 = h2.hash();
  h2.ctrlState.allowed = { status: "ok", routes: [R("free-1"), R("paid-1"), R("lead-next")] };
  const dec = h2.ctrl.resolveDispatch(K, "PM");
  assert.equal(dec.ok, false); assert.equal(dec.code, "PRW_DELEGATE_PAID_FALLBACK_UNAVAILABLE");
  assert.ok(dec.reason.includes("allowedModels"));
  v = h2.ctrl.view(K);
  assert.equal(v.paidFallback.state, "ready"); assert.equal(v.paidFallback.available, false); assert.equal(v.paidFallback.active, false);
  assert.ok(v.paidFallback.label.includes("not in live allowedModels"));
  assert.equal(h2.hash(), hash2);
  // new controller (restart) reuses the same persisted snapshot; free stays OFF until user enables again; Lead route change does not rewrite
  h2.setCurrentRoute(R("lead-next"));
  const restart = createFreePrwController({ modelSelection: h2.store, allowedFn: () => h2.ctrlState.allowed, observer: fakeObserver(), paidFallback: h2.paidStore, detector: { async fullDetect() { throw new Error("no auto run"); }, async fastCheck() { throw new Error("no auto"); }, async verifyPinnedRoute() { throw new Error("no auto"); } }, now: () => 1, setIntervalFn: () => ({ unref() {} }), clearIntervalFn() {} });
  assert.equal(restart.view(K).state, "OFF"); assert.equal(restart.resolveDispatch(K, "PM").source, "default");
  assert.equal(restart.view(K).paidFallback.route.model, "lead-paid"); assert.equal(h2.hash(), hash2);
});

// ---------------- delegate tool + modelsView ----------------
test("delegate tool passes the saved paid fallback route to startActivation with modelSource=paid_fallback; manual pin wins; disallowed paid blocks before reserve (mock only)", async () => {
  const hpaid = makeHarness({ fullResult: { verified: [], blocked: [], snapshots: {} } });
  const store = hpaid.store;
  hpaid.ctrl.enable(K); await flush();
  assert.equal(hpaid.ctrl.view(K).state, "DEGRADED_FAST_WATCH");
  const captured = []; let reserves = 0; const notes = [];
  const ctx = {
    logger: { info() {}, warn() {} },
    get(n) { return n === "subagentModelSelection" ? { allowedRoutes: () => hpaid.ctrlState.allowed.routes } : undefined; },
    subagents: { rootOf: () => ({ id: K }), async startActivation(spec) { captured.push(spec); return { childId: spec.childId, name: "child" }; } },
  };
  const fakeStore = { reserve() { reserves += 1; return { childId: `child-${reserves}` }; }, markStatus() {} };
  const freePrw = { resolveDispatch: (k, role) => hpaid.ctrl.resolveDispatch(k, role), noteSpawn: (k, info) => { notes.push({ k, ...info }); hpaid.ctrl.noteSpawn(k, info); } };
  const { definition, audit } = createDelegateTool(ctx, { table: ROLE_TABLE, store: fakeStore, roleOf: () => "lead", logger: ctx.logger, modelSelection: store, freePrw });
  const r = await definition.execute({ role: "pm", task: "t" }, { agent: { id: K } });
  assert.ok(r.childId); assert.deepEqual(captured[0].agentOptions, R("lead-paid"));
  assert.equal("agentPreset" in captured[0], false);
  assert.equal(audit.at(-1).modelSource, "paid_fallback");
  assert.equal(notes[0].source, "paid_fallback"); assert.deepEqual(notes[0].route, R("lead-paid"));
  // manual pin overrides paid fallback
  store.setPin(K, "PM", R("paid-1"));
  await definition.execute({ role: "pm", task: "t2" }, { agent: { id: K } });
  assert.deepEqual(captured[1].agentOptions, R("paid-1")); assert.equal(audit.at(-1).modelSource, "manual");
  // live allowedModels no longer contains the saved paid route -> blocked before any reserve/startActivation
  hpaid.ctrlState.allowed = { status: "ok", routes: [R("free-1"), R("paid-1")] };
  const reservesBefore = reserves; const capturedBefore = captured.length;
  store.setPin(K, "PM", null);
  await assert.rejects(() => definition.execute({ role: "pm", task: "t3" }, { agent: { id: K } }), (e) => e.code === "PRW_DELEGATE_PAID_FALLBACK_UNAVAILABLE");
  assert.equal(reserves, reservesBefore); assert.equal(captured.length, capturedBefore);
  // modelsView additive fields + existing pin/state compatibility
  hpaid.ctrlState.allowed = { status: "ok", routes: [R("free-1"), R("paid-1"), R("lead-paid")] };
  hpaid.store.setPin(K, "Review", R("paid-1"));
  const mv = modelsView({ get: (n) => (n === "subagentModelSelection" ? { allowedRoutes: () => [R("paid-1"), R("lead-paid")] } : undefined) }, store, { rootId: K, isChild: false }, { free: hpaid.ctrl.view(K), lead: { route: R("lead-paid"), at: 1, source: "model.current" } });
  assert.equal(mv.paidFallback.active, true); assert.equal(mv.paidFallback.route.model, "lead-paid");
  assert.equal(mv.roles.WH.paidFallback, true); assert.equal(mv.roles.WH.source, "paid_fallback"); assert.equal(mv.roles.WH.verified, false);
  assert.equal(mv.roles.Review.pin.model, "paid-1"); assert.equal(mv.roles.Review.state, "manual");
  assert.equal(mv.lead.readonly, true);
});

// ---------------- Host API integration ----------------
const realPaidFile = () => path.join(process.env.DSH_HOME && String(process.env.DSH_HOME).trim() ? String(process.env.DSH_HOME).trim() : path.join(os.homedir(), ".dsh"), "prw", "paid-fallback.json");

async function makeEnv({ detector, consent = true, initialAllowed = [R("free-1"), R("free-2"), R("paid-1"), R("lead-paid")], paidRoute = R("lead-paid") } = {}) {
  const { resetSharedModelSelection } = await import("../lib/prw-model-selection.mjs");
  resetSharedModelSelection();
  const root = tmpDir("prw-paid-host-");
  const ws = path.join(root, "ws"); const taskDir = path.join(ws, ".dsh", "tasks", "demo");
  fs.mkdirSync(taskDir, { recursive: true });
  fs.writeFileSync(path.join(taskDir, "status.json"), JSON.stringify({ title: "Demo", stage: "build", percent: 30, watchSessionId: "sess-root" }), "utf8");
  const prwHome = path.join(root, "prw-home"); fs.mkdirSync(prwHome, { recursive: true });
  if (consent) acceptConsent({ stateDir: prwHome, version: TERMS_VERSION, hash: TERMS_HASH, checkbox: true, now: new Date() });
  const routes = new Map(); const listeners = new Map(); const intervals = []; const warns = [];
  const rootAgent = { id: "sess-root", model: { current: () => ({ provider: paidRoute.provider, model: paidRoute.model }) }, session: { header: { id: "sess-root", agentPreset: "prw-lead" } } };
  const childAgent = { id: "sess-child", parentSession: "sess-root", session: { header: { id: "sess-child", parentSession: "sess-root", agentPreset: "prw-lead" } } };
  const agents = new Map([["sess-root", rootAgent], ["sess-child", childAgent]]);
  let allowed = initialAllowed.map(x => ({ ...x }));
  const webServer = { register(def) { routes.set(def.path, def.handler); return () => routes.delete(def.path); } };
  const services = {
    webServer, sessions: { get: (id) => (agents.has(id) ? { id } : undefined) },
    workingDirectory: { get: (s) => (s && s.id && s.id.startsWith("sess-") ? ws : null), defaultDirectory: null },
    agents: { get: (id) => agents.get(id) }, subagents: { rootOf: (a) => (a && (a === childAgent || a.parentSession === "sess-root") ? rootAgent : a) },
    subagentModelSelection: { allowedRoutes: () => allowed.map(x => ({ ...x })) },
  };
  const hostCtx = { webServer, get(n) { return services[n]; }, effect() {} };
  let nowMs = 1700000000000;
  const ctx = {
    logger: { info() {}, warn: (m) => warns.push(String(m)) },
    on(e, f) { const l = listeners.get(e) ?? []; l.push(f); listeners.set(e, l); return () => {}; },
    effect() {}, inject(_d, cb) { cb(hostCtx); return () => {}; }, get(n) { return services[n]; },
  };
  const { apply } = await import("../index.js");
  apply(ctx, {
    prwHome, now: () => nowMs, fetchImpl: async () => { throw new Error("host tests must not hit the real network"); },
    tokenProvider: () => ({ token: "unused", source: "test" }), setIntervalFn: (fn, ms) => { const t = { fn, ms, unref() {}, cleared: false }; intervals.push(t); return t; },
    clearIntervalFn: (t) => { if (t) t.cleared = true; }, setTimeoutFn: () => ({ unref() {} }), clearTimeoutFn() {}, taskScanIntervalMs: 600000, requestTimeoutMs: 1000,
    snapshotDir: path.join(root, "snapshots"), fastWatchIntervalMs: 299000, roleOfAgentOverride: (a) => a?.__role ?? null,
    freeDetector: detector ?? { async fullDetect() { return { verified: [], blocked: [{ provider: "prov", reason: "http_429" }], snapshots: {} }; }, async fastCheck() { return { results: {}, candidates: [], anyUnknown: false }; }, async verifyPinnedRoute() { return { ok: false }; } },
  });
  async function request(method, p, body) {
    const u = new URL(p, "http://127.0.0.1"); const handler = routes.get(u.pathname); assert.ok(handler, `route ${u.pathname}`);
    const req = { method, url: p, headers: {}, async *[Symbol.asyncIterator]() { if (body !== undefined) yield Buffer.from(JSON.stringify(body)); } };
    const res = { status: 0, body: null, writeHead(s) { this.status = s; }, end(s) { if (s) this.body = JSON.parse(s); } };
    await handler(req, res); return { status: res.status, body: res.body };
  }
  const paidFile = path.join(prwHome, "paid-fallback.json");
  return {
    root, ws, taskDir, prwHome, request, warns, intervals, listeners, agents, rootAgent, childAgent, paidFile,
    advance(ms) { nowMs += ms; },
    setAllowed(routes2) { allowed = routes2.map(x => ({ ...x })); },
    statusFree: () => JSON.parse(fs.readFileSync(path.join(taskDir, "status.json"), "utf8")).freePrw,
  };
}

test("Host API: GET models/free-prw expose paidFallback; set-paid-fallback requires live root + live allowedModels, persists only route, never changes pins; enable without free uses paid fallback with (may charge) log", async () => {
  const realBefore = fs.existsSync(realPaidFile()) ? sha(realPaidFile()) : null;
  const e = await makeEnv();
  // read-only GETs (root + child) expose state but never initialize/create the machine-level snapshot
  let r = await e.request("GET", "/api/prw-progress/models?sessionId=sess-root");
  assert.equal(r.status, 200); assert.equal(r.body.paidFallback.state, "missing"); assert.equal(r.body.paidFallback.configured, false); assert.equal(r.body.paidFallback.active, false);
  r = await e.request("GET", "/api/prw-progress/models?sessionId=sess-child");
  assert.equal(r.status, 200); assert.equal(r.body.writable, false); assert.equal(r.body.paidFallback.state, "missing");
  r = await e.request("GET", "/api/prw-progress/free-prw?sessionId=sess-root");
  assert.equal(r.status, 200); assert.equal(r.body.paidFallback.state, "missing");
  assert.equal(fs.existsSync(e.paidFile), false, "GET/view never write paid-fallback.json");
  // scope: child/daily/unknown refused; invalid/non-allowed route 400; file still absent; pins untouched
  r = await e.request("POST", "/api/prw-progress/models", { sessionId: "sess-child", action: "set-paid-fallback", route: R("paid-1") }); assert.equal(r.status, 403);
  r = await e.request("POST", "/api/prw-progress/models", { sessionId: "sess-root", action: "set-paid-fallback", route: { provider: "prov" } }); assert.equal(r.status, 400); assert.equal(r.body.code, "model_route_invalid");
  r = await e.request("POST", "/api/prw-progress/models", { sessionId: "sess-root", action: "set-paid-fallback", route: R("not-allowed") }); assert.equal(r.status, 400); assert.equal(r.body.code, "model_not_allowed");
  assert.equal(fs.existsSync(e.paidFile), false);
  // explicit user set (allowedModels) persists; pins remain null/default; response exposes it
  r = await e.request("POST", "/api/prw-progress/models", { sessionId: "sess-root", action: "set-paid-fallback", route: R("paid-1"), role: "PM", extra: "ignored" });
  assert.equal(r.status, 200); assert.equal(r.body.paidFallback.route.model, "paid-1"); assert.equal(r.body.paidFallback.source, "user"); assert.equal(r.body.paidFallback.active, false);
  assert.equal(r.body.roles.PM.pin, null); assert.equal(r.body.roles.PM.state, "default");
  let doc = JSON.parse(fs.readFileSync(e.paidFile, "utf8")); assert.deepEqual(doc.route, R("paid-1")); assert.equal(doc.source, "user"); assert.deepEqual(Object.keys(doc).sort(), ["initializedAt", "route", "schemaVersion", "source", "updatedAt"].sort());
  const initAt = doc.initializedAt;
  e.advance(5000);
  r = await e.request("POST", "/api/prw-progress/models", { sessionId: "sess-root", action: "set-paid-fallback", route: R("lead-paid") });
  assert.equal(r.status, 200); assert.equal(r.body.paidFallback.route.model, "lead-paid");
  doc = JSON.parse(fs.readFileSync(e.paidFile, "utf8")); assert.deepEqual(doc.route, R("lead-paid")); assert.equal(doc.initializedAt, initAt); assert.ok(doc.updatedAt !== initAt);
  // enable free: detection finds no free -> stays enabled degraded with paid fallback active; old failure flag not mirrored as false
  r = await e.request("POST", "/api/prw-progress/free-prw", { sessionId: "sess-root", id: "demo", enabled: true });
  assert.equal(r.status, 200); assert.equal(r.body.state, "DETECTING_FULL");
  await flush(10);
  r = await e.request("GET", "/api/prw-progress/free-prw?sessionId=sess-root");
  assert.equal(r.body.state, "DEGRADED_FAST_WATCH"); assert.equal(r.body.enabled, true); assert.equal(r.body.lastError, null);
  assert.equal(r.body.paidFallback.active, true); assert.equal(r.body.paidFallback.state, "ready"); assert.equal(r.body.paidFallback.reason.code, "free_no_qualified_models");
  assert.equal(r.body.roles.PM.source, "paid_fallback"); assert.equal(r.body.roles.PM.verified, false); assert.deepEqual(r.body.roles.PM.effective, R("lead-paid"));
  assert.ok(r.body.roles.PM.note.includes("Paid fallback") && r.body.roles.PM.note.includes("may incur charges"));
  assert.equal(r.body.verifiedRoutes.length, 0);
  assert.equal(e.statusFree(), true, "free run enabled mirror stays true (mixed state; not 'all free')");
  r = await e.request("GET", "/api/prw-progress/models?sessionId=sess-root");
  assert.equal(r.body.paidFallback.active, true); assert.deepEqual(r.body.paidFallback.route, R("lead-paid"));
  assert.equal(r.body.roles.PM.paidFallback, true); assert.equal(r.body.roles.PM.source, "paid_fallback"); assert.equal(r.body.roles.PM.state, "default");
  assert.ok(e.warns.some(w => w.includes("[prw-free]") && w.includes("付费兜底（可能收费）") && w.includes("paid_fallback_enabled")), "Host logger.warn has explicit paid/may-charge outlet");
  assert.ok(e.warns.every(w => !/token|api[_-]?key/i.test(w)), "log outlet sanitized (no credentials)");
  // user set cannot change pins; a manual pin still overrides the paid fallback
  r = await e.request("POST", "/api/prw-progress/models", { sessionId: "sess-root", role: "Review", route: R("paid-1") });
  assert.equal(r.status, 200); assert.equal(r.body.roles.Review.pin.model, "paid-1"); assert.equal(r.body.paidFallback.route.model, "lead-paid");
  // real user home file untouched
  assert.equal(fs.existsSync(realPaidFile()) ? sha(realPaidFile()) : null, realBefore, "tests never touch the real DSH_HOME paid-fallback.json");
});

test("Host errorObserver: verified free route failure invalidates that role -> next dispatch paid fallback; consent gate prevents any fallback within it (2 listeners unchanged)", async () => {
  const realBefore = fs.existsSync(realPaidFile()) ? sha(realPaidFile()) : null;
  const detSuccess = { async fullDetect() { return { verified: [{ provider: "prov", model: "free-1", roles: ["PM", "Review", "WH"] }], blocked: [], snapshots: {} }; }, async fastCheck() { return { results: {}, candidates: [], anyUnknown: false }; }, async verifyPinnedRoute(o) { return { ok: true, roles: [o.role] }; } };
  const { getSharedFreePrw } = await import("../lib/prw-free-prw.mjs");
  const e = await makeEnv({ detector: detSuccess });
  assert.equal(e.listeners.get("agent/error").length, 2, "no extra agent/error listener added");
  let r = await e.request("POST", "/api/prw-progress/free-prw", { sessionId: "sess-root", id: "demo", enabled: true });
  assert.equal(r.status, 200); await flush(10);
  r = await e.request("GET", "/api/prw-progress/free-prw?sessionId=sess-root");
  assert.equal(r.body.state, "FREE_SILENT"); assert.equal(r.body.roles.PM.verified, true);
  const ctrl = getSharedFreePrw();
  ctrl.noteSpawn("sess-root", { childId: "child-free", role: "PM", route: R("free-1"), source: "free" });
  const child = { id: "child-free", __role: "pm", parentSession: "sess-root", model: { current: () => ({ provider: "prov", model: "free-1" }) } };
  for (const fn of e.listeners.get("agent/error") || []) { try { fn({ agent: child, turn: 1, step: 1, error: { status: 429, code: "rate_limit", message: "rate limited" } }); } catch { /* auto-resume listener may not understand this fake agent */ } }
  await flush(2);
  r = await e.request("GET", "/api/prw-progress/free-prw?sessionId=sess-root");
  assert.equal(r.body.state, "DEGRADED_FAST_WATCH"); assert.ok(r.body.invalidated.includes("PM|prov|free-1"));
  assert.equal(r.body.roles.PM.source, "paid_fallback"); assert.equal(r.body.roles.PM.verified, false); assert.equal(r.body.lastFreeFailure.errorClass, "rate_limit");
  assert.equal(r.body.roles.Review.source, "free", "other roles keep verified free");
  assert.equal(ctrl.resolveDispatch("sess-root", "PM").source, "paid_fallback");
  assert.equal(ctrl.resolveDispatch("sess-root", "Review").source, "free");
  // paid-source child failure through the real Host errorObserver: assigned.source is forwarded -> paid failure recorded, no free invalidation
  ctrl.noteSpawn("sess-root", { childId: "child-paid", role: "PM", route: R("lead-paid"), source: "paid_fallback" });
  const paidChild = { id: "child-paid", __role: "pm", parentSession: "sess-root", model: { current: () => ({ provider: "prov", model: "lead-paid" }) } };
  const invBefore = [...r.body.invalidated];
  for (const fn of e.listeners.get("agent/error") || []) { try { fn({ agent: paidChild, turn: 1, step: 1, error: { status: 429, code: "rate_limit", message: "paid fallback rate limited" } }); } catch { /* ignore */ } }
  await flush(2);
  r = await e.request("GET", "/api/prw-progress/free-prw?sessionId=sess-root");
  assert.equal(r.body.paidFallback.lastFailure.model, "lead-paid");
  assert.equal(r.body.paidFallback.lastFailure.role, "PM");
  assert.deepEqual(r.body.invalidated, invBefore, "paid child failure never invalidates any free route");
  assert.ok(r.body.logs.some(l => l.event === "paid_fallback_failed" && l.detail.source === "paid_fallback"));
  // consent gate: without accepted consent the errorObserver returns early -> failure does not invalidate the free plan
  const e2 = await makeEnv({ detector: detSuccess, consent: false });
  const ctrl2 = getSharedFreePrw();
  ctrl2.enable("sess-root"); await flush(10);
  assert.equal(ctrl2.view("sess-root").state, "FREE_SILENT");
  ctrl2.noteSpawn("sess-root", { childId: "child-free2", role: "PM", route: R("free-1"), source: "free" });
  const child2 = { id: "child-free2", __role: "pm", parentSession: "sess-root", model: { current: () => ({ provider: "prov", model: "free-1" }) } };
  for (const fn of e2.listeners.get("agent/error") || []) { try { fn({ agent: child2, turn: 1, step: 1, error: { status: 429, code: "rate_limit", message: "rate limited" } }); } catch { /* ignore */ } }
  await flush(2);
  assert.equal(ctrl2.view("sess-root").state, "FREE_SILENT", "consent gate kept: no failure handling without consent");
  assert.equal(ctrl2.view("sess-root").roles.PM.verified, true);
  assert.deepEqual(ctrl2.view("sess-root").invalidated, []);
  assert.equal(fs.existsSync(realPaidFile()) ? sha(realPaidFile()) : null, realBefore, "tests never touch the real DSH_HOME paid-fallback.json");
});
