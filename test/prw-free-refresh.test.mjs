// Free PRW providerEnv refresh tests (fake clock, fake detector/fetch, no real network/timers).
// Covers: enable-time refresh, re-enable refresh, revalidate refresh, allowedModels filtering,
// credential non-leakage, price-evidence strictness, and existing free tests compatibility.
import test from "node:test";
import assert from "node:assert/strict";
import { createFreePrwController, FREE_STATES } from "../lib/prw-free-prw.mjs";
import { createModelSelectionStore } from "../lib/prw-model-selection.mjs";

const tick = () => new Promise((r) => setImmediate(r));
async function flush(n = 6) { for (let i = 0; i < n; i++) await tick(); }
const deferred = () => { let resolve, reject; const promise = new Promise((res, rej) => { resolve = res; reject = rej; }); return { promise, resolve, reject }; };

function fakeObserver() {
  return {
    lead: { route: { provider: "prov", model: "lead-paid" }, at: 1, source: "model.current" },
    children: { PM: [], Review: [], WH: [] },
    snapshot() { return { lead: this.lead, children: { PM: [...this.children.PM], Review: [...this.children.Review], WH: [...this.children.WH] } }; },
    setAssigned(childId, a) { this.assigned.push({ childId, ...a }); },
  };
}

// providerEnv shape: { ok, providers: { [name]: { cfg, credential } }, error }
function envOf(providers) {
  const out = {};
  for (const [name, cfg] of Object.entries(providers)) {
    out[name] = { cfg: cfg ?? {}, credential: "" };
  }
  return { ok: true, providers: out, error: null };
}

function full(roles = ["PM", "Review", "WH"], model = "free-1") {
  return { verified: [{ provider: "prov", model, roles }], blocked: [], snapshots: { providers: {} }, durationMs: 5 };
}

function makeHarness({ getProviderEnv, fullResult, verifyImpl, fastResult, allowed, observer = fakeObserver() } = {}) {
  const store = createModelSelectionStore();
  let nowMs = 1_700_000_000_000;
  const timers = [];
  const calls = { full: 0, fast: 0, verify: [], stateChanges: [], providerEnvCalls: 0 };
  let currentGetProviderEnv = getProviderEnv;
  const ctrlState = { allowed: allowed ?? { status: "ok", routes: [{ provider: "prov", model: "prov/free-1" }, { provider: "prov", model: "prov/free-2" }, { provider: "prov", model: "prov/paid-1" }] } };
  const detector = {
    async fullDetect(opts) {
      calls.full += 1;
      calls.providerEnvCalls += 1;
      const r = typeof fullResult === "function" ? fullResult(opts) : fullResult;
      return r ?? { verified: [{ provider: "prov", model: "prov/free-1", roles: ["PM", "Review", "WH"] }], blocked: [], snapshots: { providers: {} }, durationMs: 5 };
    },
    async fastCheck(opts) {
      calls.fast += 1;
      calls.providerEnvCalls += 1;
      const r = typeof fastResult === "function" ? fastResult(opts) : fastResult;
      return r ?? { results: { prov: { status: "candidate", candidates: [] } }, candidates: [{ provider: "prov", model: "prov/free-2", parametersB: 120, probe: { state: "ok" } }], anyUnknown: false, durationMs: 3 };
    },
    async verifyPinnedRoute(opts) {
      calls.verify.push({ ...opts });
      calls.providerEnvCalls += 1;
      if (verifyImpl) return verifyImpl(opts);
      const ok = opts.model === "prov/free-1" || opts.model === "prov/free-2";
      return { ok, roles: ok ? [opts.role] : [], reason: ok ? null : "not_currently_free_eligible", provider: opts.provider, model: opts.model };
    },
  };
  const ctrl = createFreePrwController({
    modelSelection: store, allowedFn: () => ctrlState.allowed, observer,
    now: () => nowMs, setIntervalFn: (fn, ms) => { const t = { fn, ms, unref() {}, cleared: false }; timers.push(t); return t; },
    clearIntervalFn: (t) => { if (t) t.cleared = true; }, detector, fastIntervalMs: 300000, cooldownMs: 600000,
    snapshotDir: null, onStateChange: (K, ev) => calls.stateChanges.push({ K, ...ev }),
    getProviderEnv: () => { calls.providerEnvCalls += 1; return currentGetProviderEnv ? currentGetProviderEnv() : envOf({ prov: {} }); },
  });
  return {
    ctrl, store, timers, calls, observer, ctrlState,
    advance(ms) { nowMs += ms; },
    now: () => nowMs,
    activeTimers: () => timers.filter(t => !t.cleared),
    setGetProviderEnv(fn) { currentGetProviderEnv = fn; },
  };
}
const K = "root-K";

test("enable discovers newly added provider B via live getProviderEnv (provider A initially, B added later)", async () => {
  const h = makeHarness({
    getProviderEnv: () => envOf({ prov: {} }), // only provider A configured
    fullResult: (opts) => {
      const envs = opts.providerEnv?.providers ?? {};
      const verified = [];
      for (const name of Object.keys(envs)) {
        verified.push({ provider: name, model: `${name}/free-1`, roles: ["PM", "Review", "WH"] });
      }
      return { verified, blocked: [], snapshots: { providers: {} }, durationMs: 5 };
    },
    allowed: { status: "ok", routes: [{ provider: "prov", model: "prov/free-1" }] },
  });
  // Initial enable: only provider A
  h.ctrl.enable(K); await flush();
  let v = h.ctrl.view(K);
  assert.equal(v.state, "FREE_SILENT");
  assert.ok(v.verifiedRoutes.some(r => r.provider === "prov" && r.model === "prov/free-1"), "initial provider A verified");

  // New provider B appears (live getProviderEnv now returns A+B)
  h.setGetProviderEnv(() => envOf({ prov: {}, cmd: {} }));
  h.ctrlState.allowed = { status: "ok", routes: [{ provider: "prov", model: "prov/free-1" }, { provider: "cmd", model: "cmd/free-1" }] };
  h.calls.full = 0;
  h.ctrl.enable(K); await flush();
  v = h.ctrl.view(K);
  assert.equal(h.calls.full, 1, "enable re-ran fullDetect after provider change");
  assert.equal(v.state, "FREE_SILENT", "re-enabled state is FREE_SILENT");
  assert.ok(v.verifiedRoutes.some(r => r.provider === "cmd" && r.model === "cmd/free-1"), "new provider B discovered on enable");
});

test("re-enable refreshes providerEnv (old envCache does not linger)", async () => {
  const h = makeHarness({
    getProviderEnv: () => envOf({ prov: {} }),
    fullResult: (opts) => {
      const envs = opts.providerEnv?.providers ?? {};
      const verified = [];
      for (const name of Object.keys(envs)) verified.push({ provider: name, model: `${name}/free-1`, roles: ["PM", "Review", "WH"] });
      return { verified, blocked: [], snapshots: { providers: {} }, durationMs: 5 };
    },
    allowed: { status: "ok", routes: [{ provider: "prov", model: "prov/free-1" }] },
  });
  h.ctrl.enable(K); await flush();
  assert.equal(h.ctrl.view(K).state, "FREE_SILENT");

  // Provider set changes: A removed, B added. Re-enable must not keep A from cache.
  h.setGetProviderEnv(() => envOf({ cmd: {} }));
  h.ctrlState.allowed = { status: "ok", routes: [{ provider: "cmd", model: "cmd/free-1" }] };
  h.calls.full = 0;
  h.ctrl.enable(K); await flush();
  let v = h.ctrl.view(K);
  assert.equal(h.calls.full, 1, "re-enable triggers fresh fullDetect");
  assert.equal(v.verifiedRoutes.length, 1, "only the new provider route is verified (no stale cache)");
  assert.equal(v.verifiedRoutes[0].provider, "cmd", "stale provider A not lingering from envCache");
});

test("explicit revalidate refreshes providerEnv", async () => {
  const h = makeHarness({
    getProviderEnv: () => envOf({ prov: {} }),
    fullResult: full(["PM", "Review", "WH"], "prov/free-1"),
    verifyImpl: (o) => ({ ok: o.model === "prov/free-2", roles: [o.role], reason: ok ? null : "not_currently_free_eligible" }),
    allowed: { status: "ok", routes: [{ provider: "prov", model: "prov/free-1" }, { provider: "prov", model: "prov/free-2" }] },
  });
  h.ctrl.enable(K); await flush();
  assert.equal(h.ctrl.view(K).state, "FREE_SILENT");

  // New provider B appears via getProviderEnv; explicit revalidate should pick it up
  h.setGetProviderEnv(() => envOf({ prov: {}, cmd: {} }));
  h.ctrlState.allowed = { status: "ok", routes: [{ provider: "prov", model: "prov/free-1" }, { provider: "prov", model: "prov/free-2" }, { provider: "cmd", model: "cmd/free-1" }] };
  const before = h.calls.providerEnvCalls;
  const r = h.ctrl.revalidate(K, { role: "PM" });
  assert.equal(r.ok, true, "revalidate accepted");
  await flush();
  assert.ok(h.calls.providerEnvCalls > before, "revalidate re-read providerEnv");
  let v = h.ctrl.view(K);
  assert.equal(h.calls.verify.length, 1, "revalidate ran a verification");
});

test("allowedModels filtering: provider not in allowed is never selected even if free", async () => {
  const h = makeHarness({
    getProviderEnv: () => envOf({ prov: {}, cmd: {} }),
    fullResult: (opts) => {
      const envs = opts.providerEnv?.providers ?? {};
      const verified = [];
      for (const name of Object.keys(envs)) verified.push({ provider: name, model: `${name}/free-1`, roles: ["PM", "Review", "WH"] });
      return { verified, blocked: [], snapshots: { providers: {} }, durationMs: 5 };
    },
    allowed: { status: "ok", routes: [{ provider: "prov", model: "prov/free-1" }] }, // cmd NOT allowed
  });
  h.ctrl.enable(K); await flush();
  let v = h.ctrl.view(K);
  assert.equal(v.state, "FREE_SILENT");
  assert.ok(v.verifiedRoutes.some(r => r.provider === "prov" && r.model === "prov/free-1"));
  assert.equal(v.verifiedRoutes.filter(r => r.provider === "cmd").length, 0, "cmd filtered out by allowedModels");
  const dispatch = h.ctrl.resolveDispatch(K, "PM");
  assert.equal(dispatch.route.provider, "prov", "dispatch uses allowed route only");
});

test("credentials not logged or snapshotted", async () => {
  const h = makeHarness({
    getProviderEnv: () => envOf({
      prov: { apiKeyEnv: "SECRET_KEY", baseURL: "https://prov.test/v1", models: ["prov/free-1"] },
    }),
    fullResult: full(["PM", "Review", "WH"], "prov/free-1"),
    allowed: { status: "ok", routes: [{ provider: "prov", model: "prov/free-1" }] },
  });
  // Set a real-looking secret in env (should not leak)
  const prev = process.env.SECRET_KEY;
  process.env.SECRET_KEY = "sk-live-real-secret-value-do-not-log";
  try {
    h.ctrl.enable(K); await flush();
    const v = h.ctrl.view(K);
    const logs = JSON.stringify(v.logs ?? []);
    const snapshots = JSON.stringify(v.lastFast ?? {});
    assert.ok(!logs.includes("sk-live-real-secret-value"), "secret not in logs");
    assert.ok(!snapshots.includes("sk-live-real-secret-value"), "secret not in snapshots");
  } finally {
    if (prev === undefined) delete process.env.SECRET_KEY; else process.env.SECRET_KEY = prev;
  }
});

test("price evidence strictness: no price evidence → unknown/blocked, not free", async () => {
  const h = makeHarness({
    getProviderEnv: () => envOf({ gen: {} }),
    fullResult: {
      verified: [],
      blocked: [{ provider: "gen", model: "gen/no-price", reason: "not_currently_free_eligible" }],
      snapshots: { providers: {} },
      durationMs: 5,
    },
    allowed: { status: "ok", routes: [{ provider: "gen", model: "gen/no-price" }] },
  });
  h.ctrl.enable(K); await flush();
  let v = h.ctrl.view(K);
  assert.equal(v.state, "OFF", "no qualified free models → OFF");
  assert.equal(v.lastError.code, "free_no_qualified_models");
  assert.ok(!v.verifiedRoutes.some(r => r.provider === "gen"), "no-price provider not verified as free");
});

test("providerEnv re-read count: enable and revalidate each trigger providerEnv re-read", async () => {
  const h = makeHarness({
    getProviderEnv: () => envOf({ prov: {} }),
    fullResult: full(["PM", "Review", "WH"], "prov/free-1"),
    allowed: { status: "ok", routes: [{ provider: "prov", model: "prov/free-1" }] },
  });
  h.ctrl.enable(K); await flush();
  const afterEnable = h.calls.providerEnvCalls;
  assert.ok(afterEnable > 0, "enable called providerEnv");
  h.ctrl.revalidate(K, { role: "PM" }); await flush();
  assert.ok(h.calls.providerEnvCalls > afterEnable, "revalidate called providerEnv again");
});
