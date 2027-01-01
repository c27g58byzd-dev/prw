// Free PRW controller (P2): per-root in-memory state machine (this run only; restart = OFF).
// OFF -> DETECTING_FULL -> FREE_SILENT | DEGRADED_FAST_WATCH | OFF(failure/cancel)
// DEGRADED_FAST_WATCH --(candidate, auto/pinned recovery)--> VERIFYING_RECOVERY -> FREE_SILENT | DEGRADED_FAST_WATCH
// The complete detector is the only path that grants verified routes; fast check never grants verified.
import { getSharedModelSelection, isRouteAllowed } from "./prw-model-selection.mjs";
import { fullDetect, fastCheck, verifyPinnedRoute, resolveProviderEnv } from "./prw-free-detector.mjs";

export const FREE_ROLES = ["PM", "Review", "WH"];
export const FREE_STATES = Object.freeze({ OFF: "OFF", DETECTING_FULL: "DETECTING_FULL", FREE_SILENT: "FREE_SILENT", DEGRADED_FAST_WATCH: "DEGRADED_FAST_WATCH", VERIFYING_RECOVERY: "VERIFYING_RECOVERY" });
export const DEFAULT_FAST_INTERVAL_MS = 300_000;
export const DEFAULT_COOLDOWN_MS = 600_000;
export const FREE_KICKER = "Free first (new PRW subagent dispatches only, this run; verified when enabled / fast check every 300s when degraded)";
const SYM = Symbol.for("dsh-prw.free-prw.v1");
const rk = (role, r) => `${role}|${r.provider}|${r.model}`;
function safeMsg(e) {
  let s = String(e?.message ?? e ?? "error");
  s = s.replace(/Bearer\s+\S+/gi, "Bearer <redacted>").replace(/[A-Za-z0-9_-]{32,}/g, "<redacted>");
  return s.slice(0, 240);
}
function emptyRoles() { return { PM: { pin: null }, Review: { pin: null }, WH: { pin: null } }; }

export function createFreePrwController(options = {}) {
  const store = options.modelSelection ?? getSharedModelSelection();
  const now = options.now ?? (() => Date.now());
  const fetchImpl = options.fetchImpl ?? fetch;
  const fastIntervalMs = Number.isFinite(options.fastIntervalMs) ? options.fastIntervalMs : DEFAULT_FAST_INTERVAL_MS;
  const cooldownMs = Number.isFinite(options.cooldownMs) ? options.cooldownMs : DEFAULT_COOLDOWN_MS;
  const maxAutoVerifyPerHour = Number.isFinite(options.maxAutoVerifyPerHour) ? options.maxAutoVerifyPerHour : 6;
  const maxProbes = Number.isFinite(options.maxProbes) ? options.maxProbes : 2;
  const detector = options.detector ?? { fullDetect, fastCheck, verifyPinnedRoute };
  const observer = options.observer ?? null;
  const paidFallback = options.paidFallback ?? null;
  const allowedFn = typeof options.allowedFn === "function" ? options.allowedFn : () => ({ status: "unavailable", routes: [] });
  const snapshotDir = options.snapshotDir === undefined ? null : options.snapshotDir;
  const timeoutMs = options.timeoutMs ?? 45000;
  const smokeTimeoutMs = options.smokeTimeoutMs ?? 120000;
  const dynamicProbe = options.dynamicProbe ?? null;
  let envCache = null;
  function providerEnv() {
    if (options.getProviderEnv) { try { return options.getProviderEnv(); } catch { return { ok: false, providers: {}, error: "provider_env_unavailable" }; } }
    if (!envCache) {
      try {
        if (options.providerEnv) envCache = options.providerEnv;
        else if (options.providers) envCache = resolveProviderEnv({ providers: options.providers, credentials: options.credentials ?? {}, env: options.env ?? {} });
        else envCache = resolveProviderEnv({ providers: null, credentials: options.credentials ?? null, env: options.env ?? process.env, dshHome: options.dshHome });
      } catch (e) { envCache = { ok: false, providers: {}, error: safeMsg(e) }; }
    }
    return envCache;
  }
  /** Clear the cached providerEnv and re-read from the live source (enable/revalidate entry points). */
  function refreshProviderEnv() {
    envCache = null;
    return providerEnv();
  }
  /**
   * Resolve the detection providerEnv including runtime-registered (dynamic) providers via the optional
   * async `getDynamicProviderEnv({staticEnv})` callback. It is called fresh on every enable/revalidate/fast
   * check, so newly registered providers/models are picked up without restarting the plugin.
   * Missing callback => static env unchanged; failure => static env + dynamic_unavailable (never throws).
   */
  async function resolveProviderEnvAsync() {
    const base = providerEnv();
    if (typeof options.getDynamicProviderEnv !== "function") return base;
    const staticEnv = base && typeof base === "object" ? base : { ok: false, providers: {}, error: "provider_env_unavailable" };
    try {
      const merged = await options.getDynamicProviderEnv({ staticEnv });
      if (merged && typeof merged === "object" && merged.providers && typeof merged.providers === "object") {
        return { ...staticEnv, ...merged, providers: merged.providers };
      }
      return { ...staticEnv, dynamic: { status: "dynamic_unavailable", discovered: [], errors: [{ stage: "resolve", error: "invalid_result" }] } };
    } catch {
      return { ...staticEnv, dynamic: { status: "dynamic_unavailable", discovered: [], errors: [{ stage: "resolve", error: "resolve_failed" }] } };
    }
  }
  /** Static-only callers get the env synchronously (no extra microtask before detector calls); dynamic callers get a Promise. */
  function providerEnvMaybeDynamic() {
    if (typeof options.getDynamicProviderEnv !== "function") return providerEnv();
    return resolveProviderEnvAsync();
  }
  const buckets = new Map();
  const onStateChange = typeof options.onStateChange === "function" ? options.onStateChange : null;
  const onLog = typeof options.onLog === "function" ? options.onLog : null;

  function log(b, event, detail) {
    const entry = { at: now(), event, ...(detail ? { detail } : {}) };
    try { b.logs.push(entry); if (b.logs.length > 100) b.logs.splice(0, b.logs.length - 100); } catch { /* ignore */ }
    try { onLog?.(b.rootId, entry); } catch { /* ignore */ }
  }
  function newBucket(rootId) {
    return {
      rootId, enabled: false, state: FREE_STATES.OFF, generation: 0, taskId: null,
      verifiedRoutes: [], invalidated: new Set(), verifiedAt: null, basisRevision: 0,
      candidates: [], lastFast: null, lastCheckAt: null, nextCheckAt: null, fastChecks: 0,
      lastError: null, verifyError: null, manualVerifyFailures: {}, cooldownUntil: 0, autoVerifyTimes: [],
      inFlight: null, pendingVerify: null, abortDetect: null, abortFast: null, abortVerify: null, timer: null,
      paidFallbackReason: null, lastFreeFailure: null, lastPaidFailure: null,
      updatedAt: now(), logs: [],
    };
  }
  function hasVerifiedRoute(b, role, route, allowed) {
    if (!route || !isRouteAllowed(route, allowed ?? allowedNow(b.rootId))) return false;
    return b.verifiedRoutes.some(v => v.provider === route.provider && v.model === route.model && Array.isArray(v.roles) && v.roles.includes(role) && !b.invalidated.has(rk(role, v)));
  }
  function autoRouteFor(b, role, allowed) {
    const a = allowed ?? allowedNow(b.rootId);
    const hit = b.verifiedRoutes.find(v => Array.isArray(v.roles) && v.roles.includes(role) && isRouteAllowed(v, a) && !b.invalidated.has(rk(role, v)));
    return hit ? { provider: hit.provider, model: hit.model } : null;
  }
  function allowedNow(rootId) {
    try { const a = allowedFn(rootId); if (a && typeof a.status === "string" && Array.isArray(a.routes)) return a; } catch { /* ignore */ }
    return { status: "unavailable", routes: [] };
  }
  /**
   * Read-only view of the persisted paid fallback (ensure=false never writes).
   * ensure=true is only used where a fallback is actually needed (enable / dispatch / full-detect fallback decision).
   */
  function paidState(rootId, allowedList, ensure) {
    if (!paidFallback || typeof paidFallback.peek !== "function") return null;
    let st;
    try {
      st = ensure && typeof paidFallback.ensureInitialized === "function" ? paidFallback.ensureInitialized(rootId) : paidFallback.peek();
    } catch (e) { st = { state: "error", reason: "state_unavailable", error: safeMsg(e) }; }
    const route = st?.route && typeof st.route.provider === "string" && typeof st.route.model === "string" && st.route.provider && st.route.model
      ? { provider: st.route.provider, model: st.route.model } : null;
    const al = allowedList ?? allowedNow(rootId);
    const allowedOk = !!route && isRouteAllowed(route, al);
    return {
      state: st?.state ?? "error", configured: st?.state === "ready" && !!route,
      available: st?.state === "ready" && !!route && allowedOk, allowed: allowedOk,
      route, source: st?.source ?? null, initializedAt: st?.initializedAt ?? null, updatedAt: st?.updatedAt ?? null,
      reason: st?.reason ?? null, error: st?.error ?? null,
    };
  }
  function paidNoticeText(route) { return `Paid fallback (may incur charges) · degraded: ${route.provider} / ${route.model}`; }
  function roleQualified(b, role, snap, allowed) {
    const pin = snap.roles[role]?.pin ?? null;
    if (pin) return hasVerifiedRoute(b, role, pin, allowed);
    return !!autoRouteFor(b, role, allowed);
  }
  function observerSnapshot(rootId) {
    try { return observer?.snapshot?.(rootId) ?? { lead: { route: null, at: null, source: null }, children: { PM: [], Review: [], WH: [] } }; } catch { return { lead: { route: null, at: null, source: null }, children: { PM: [], Review: [], WH: [] } }; }
  }
  function badRoles(b, snap, allowed) {
    const bad = new Set();
    for (const role of FREE_ROLES) if (!roleQualified(b, role, snap, allowed)) bad.add(role);
    const os = observerSnapshot(b.rootId);
    for (const role of FREE_ROLES) for (const c of (os.children?.[role] ?? [])) {
      // A child dispatched through the paid fallback is non-qualified until it is disposed, even if its route
      // later becomes a freshly verified free route (paid fallback route may equal a free route).
      if (c && c.assigned && c.assigned.source === "paid_fallback") { bad.add(role); continue; }
      if (c.route && !hasVerifiedRoute(b, role, c.route, allowed)) bad.add(role);
    }
    return bad;
  }
  function stopTimer(b) {
    if (b.timer !== null && b.timer !== undefined) { try { (options.clearIntervalFn ?? clearInterval)(b.timer); } catch { /* ignore */ } }
    b.timer = null; b.nextCheckAt = null;
  }
  function startTimer(b) {
    if (b.timer !== null && b.timer !== undefined) return;
    if (!b.enabled || b.state !== FREE_STATES.DEGRADED_FAST_WATCH) return;
    b.nextCheckAt = now() + fastIntervalMs;
    try {
      b.timer = (options.setIntervalFn ?? setInterval)(() => { try { tickFast(b.rootId); } catch { /* ignore */ } }, fastIntervalMs);
      b.timer?.unref?.();
    } catch { b.timer = null; }
  }
  /** Decide SILENT vs DEGRADED from current pins/plan/observations (no network). */
  function recompute(rootId) {
    const b = buckets.get(rootId);
    if (!b || !b.enabled) return;
    if (b.state === FREE_STATES.DETECTING_FULL || b.state === FREE_STATES.VERIFYING_RECOVERY) return;
    const snap = store.get(rootId); const allowed = allowedNow(rootId);
    const bad = badRoles(b, snap, allowed);
    if (bad.size) { b.state = FREE_STATES.DEGRADED_FAST_WATCH; startTimer(b); }
    else { b.state = FREE_STATES.FREE_SILENT; stopTimer(b); }
    b.updatedAt = now();
  }
  function abortAll(b) {
    for (const key of ["abortDetect", "abortFast", "abortVerify"]) { try { b[key]?.abort?.(); } catch { /* ignore */ } b[key] = null; }
  }
  function clearPlan(b) { b.verifiedRoutes = []; b.invalidated = new Set(); b.verifiedAt = null; b.candidates = []; b.lastFast = null; b.lastCheckAt = null; b.fastChecks = 0; b.pendingVerify = null; b.manualVerifyFailures = {}; b.cooldownUntil = 0; b.autoVerifyTimes = []; b.paidFallbackReason = null; b.lastFreeFailure = null; b.lastPaidFailure = null; }

  function validRun(b, gen, phase) {
    return !!b && b.enabled === true && b.generation === gen && b.inFlight === phase;
  }
  function upsertRoute(b, { provider, model, roles, at, source }) {
    let v = b.verifiedRoutes.find(x => x.provider === provider && x.model === model);
    if (!v) { v = { provider, model, roles: [], at, source }; b.verifiedRoutes.push(v); }
    v.at = at; v.source = source ?? v.source;
    for (const r of roles) if (!v.roles.includes(r)) v.roles.push(r);
    // A freshly verified route is no longer invalidated for its roles.
    for (const r of roles) b.invalidated.delete(rk(r, v));
  }

  async function runEnableDetection(rootId, gen) {
    const b = buckets.get(rootId);
    if (!b) return;
    const ac = new AbortController(); b.abortDetect = ac; b.basisRevision = store.get(rootId).revision;
    let res;
    try {
      const p = providerEnvMaybeDynamic();
      const penv = p && typeof p.then === "function" ? await p : p;
      res = await detector.fullDetect({
        providerEnv: penv, allowed: allowedNow(rootId), fetchImpl, now, snapshotDir,
        timeoutMs, smokeTimeoutMs, signal: ac.signal, maxCandidates: options.maxCandidates ?? 6, maxVerified: options.maxVerified ?? 3,
        dynamicProbe,
      });
    } catch (e) { res = { verified: [], blocked: [{ provider: "*", reason: "detector_error" }], detectorError: safeMsg(e) }; }
    if (!validRun(b, gen, "detect")) return;
    if (ac.signal.aborted) return;
    if (store.get(rootId).revision !== b.basisRevision) { // pins changed mid-detection: restart cleanly with a new generation
      b.generation += 1; b.abortDetect = null; log(b, "detect_restart_pin_changed"); startEnableDetection(rootId); return;
    }
    const verified = [];
    const at = now();
    for (const v of (res.verified ?? [])) {
      if (!isRouteAllowed({ provider: v.provider, model: v.model }, allowedNow(rootId))) continue;
      verified.push({ provider: v.provider, model: v.model, roles: Array.isArray(v.roles) && v.roles.length ? v.roles.slice() : [], at, source: "full" });
    }
    // Manual pins: targeted full re-verification individually (fresh smoke; never reuse old results).
    const snap = store.get(rootId);
    b.manualVerifyFailures = {};
    for (const role of FREE_ROLES) {
      const pin = snap.roles[role]?.pin ?? null; if (!pin) continue;
      const already = verified.find(v => v.provider === pin.provider && v.model === pin.model && v.roles.includes(role));
      if (already) continue;
      if (!isRouteAllowed(pin, allowedNow(rootId))) { b.manualVerifyFailures[role] = "not_allowed"; continue; }
      let rv;
      try {
        const p = providerEnvMaybeDynamic();
        const penv = p && typeof p.then === "function" ? await p : p;
        rv = await detector.verifyPinnedRoute({ provider: pin.provider, model: pin.model, role, providerEnv: penv, allowed: allowedNow(rootId), fetchImpl, now, timeoutMs, smokeTimeoutMs, signal: ac.signal, dynamicProbe });
      } catch (e) { rv = { ok: false, reason: "detector_error" }; }
      if (!validRun(b, gen, "detect")) return;
      if (store.get(rootId).revision !== b.basisRevision) { b.generation += 1; b.abortDetect = null; startEnableDetection(rootId); return; }
      if (rv?.ok === true) verified.push({ provider: pin.provider, model: pin.model, roles: [role], at: now(), source: "manual-verify" });
      else b.manualVerifyFailures[role] = rv?.reason ?? "verify_failed";
    }
    const allowedEnd = allowedNow(rootId);
    const liveVerified = verified.filter(v => v.roles.length && isRouteAllowed({ provider: v.provider, model: v.model }, allowedEnd));
    const autoRoles = FREE_ROLES.filter(r => !snap.roles[r]?.pin);
    const autoMissing = autoRoles.filter(r => !liveVerified.some(v => v.roles.includes(r)));
    const hasD = liveVerified.length > 0;
    if (!hasD || autoMissing.length) {
      const code = !hasD ? "free_no_qualified_models" : "free_coverage_missing";
      const blocked = (res.blocked ?? []).slice(0, 20).map(x => ({ provider: x.provider ?? null, model: x.model ?? null, role: x.role ?? null, reason: x.reason ?? "blocked" }));
      const message = !hasD ? "Full detection found no qualified free model" : "Some automatic roles still lack verified free coverage";
      // Paid fallback (single saved route) keeps free-PRW enabled in degraded fast-watch instead of failing OFF.
      const paid = paidState(rootId, allowedEnd, true);
      if (paid && paid.available) {
        b.verifiedRoutes = [];
        for (const v of liveVerified) upsertRoute(b, v);
        b.verifiedAt = liveVerified.length ? now() : null;
        b.lastError = null; b.verifyError = null; b.abortDetect = null; b.inFlight = null;
        b.paidFallbackReason = { code, message, roles: autoMissing.slice(), blocked: blocked.slice(0, 5), at: now() };
        b.state = FREE_STATES.DEGRADED_FAST_WATCH; b.updatedAt = now();
        log(b, "paid_fallback_enabled", { code, roles: autoMissing.slice(), provider: paid.route.provider, model: paid.route.model, rootId, blockedCount: Array.isArray(res.blocked) ? res.blocked.length : 0 });
        recompute(rootId);
        try { onStateChange?.(rootId, { enabled: true, state: b.state, generation: gen, taskId: b.taskId }); } catch { /* ignore */ }
        return;
      }
      return failEnable(rootId, gen, code, message, { roles: autoMissing, blocked, allowedStatus: allowedEnd.status, snapshot: res.snapshots ?? null, durationMs: res.durationMs ?? null });
    }
    b.verifiedRoutes = [];
    for (const v of liveVerified) upsertRoute(b, v);
    b.verifiedAt = now(); b.lastError = null; b.verifyError = null; b.abortDetect = null; b.inFlight = null;
    b.paidFallbackReason = null; b.lastFreeFailure = null;
    b.state = FREE_STATES.DEGRADED_FAST_WATCH; // let recompute decide
    b.updatedAt = now();
    log(b, "full_detection_ok", { verified: b.verifiedRoutes.map(v => ({ provider: v.provider, model: v.model, roles: v.roles })), durationMs: res.durationMs ?? null, snapshotDir: res.snapshot?.dir ?? null });
    recompute(rootId);
    try { onStateChange?.(rootId, { enabled: true, state: b.state, generation: gen, taskId: b.taskId }); } catch { /* ignore */ }
  }
  function failEnable(rootId, gen, code, message, extra = {}) {
    const b = buckets.get(rootId); if (!b) return;
    if (b.generation !== gen || !b.enabled) return;
    clearPlan(b); stopTimer(b); b.abortDetect = null; b.inFlight = null; b.enabled = false; b.state = FREE_STATES.OFF;
    b.lastError = { code, message, at: now(), ...extra }; b.updatedAt = now();
    log(b, "full_detection_failed", { code, roles: extra.roles ?? null, allowedStatus: extra.allowedStatus ?? null });
    try { onStateChange?.(rootId, { enabled: false, code, state: b.state, generation: gen, taskId: b.taskId }); } catch { /* ignore */ }
  }
  function startEnableDetection(rootId) {
    const b = buckets.get(rootId); if (!b) return;
    b.state = FREE_STATES.DETECTING_FULL; b.inFlight = "detect"; b.pendingVerify = null; b.lastError = null;
    b.verifiedRoutes = []; b.invalidated = new Set(); b.verifiedAt = null; b.cooldownUntil = 0; b.manualVerifyFailures = {};
    b.paidFallbackReason = null; b.lastFreeFailure = null; b.lastPaidFailure = null;
    b.updatedAt = now();
    const gen = b.generation;
    runEnableDetection(rootId, gen).catch((e) => {
      try { if (validRun(b, gen, "detect")) failEnable(rootId, gen, "free_detector_error", safeMsg(e)); } catch { /* ignore */ }
    });
  }

  function enable(rootId, opts = {}) {
    if (typeof rootId !== "string" || !rootId) return { ok: false, code: "free_prw_scope_unavailable" };
    // 每次 enable（包括已启用时的再次开启）都默认重新读取/重建 providerEnv，发现后来新增的 provider；
    // 刷新发生在早返回之前，所以第二次 enable 也会清零旧 envCache、重新读取实时来源。
    try { refreshProviderEnv(); } catch { /* ignore: providerEnv read failure is handled inside detector calls */ }
    let b = buckets.get(rootId);
    if (b && b.enabled) {
      if (opts.taskId) b.taskId = String(opts.taskId);
      // 已启用时的再次 enable 也重新检测：发现后来新增的 provider，进入候选/验证列表。
      b.generation += 1; startEnableDetection(rootId);
      return { ok: true, ...view(rootId) };
    }
    b = newBucket(rootId); b.taskId = opts.taskId ? String(opts.taskId) : null; b.enabled = true; b.generation += 1;
    buckets.set(rootId, b);
    log(b, "enable_requested");
    // First-initialization opportunity for the paid fallback snapshot (real need: user enabled free PRW on the live root).
    // view()/GET never initialize; ensureInitialized never overwrites an existing (valid or corrupt) file.
    try { paidState(rootId, null, true); } catch { /* ignore */ }
    startEnableDetection(rootId);
    return { ok: true, ...view(rootId) };
  }

  function disable(rootId) {
    const b = buckets.get(rootId);
    if (!b) return { ok: true, ...emptyView(rootId) };
    const wasEnabled = b.enabled;
    b.generation += 1; abortAll(b); stopTimer(b); b.inFlight = null; b.pendingVerify = null; b.enabled = false; b.state = FREE_STATES.OFF;
    clearPlan(b); b.updatedAt = now(); log(b, "disabled");
    if (wasEnabled) { try { onStateChange?.(rootId, { enabled: false, state: b.state, generation: b.generation, taskId: b.taskId }); } catch { /* ignore */ } }
    return { ok: true, ...view(rootId) };
  }
  function cancel(rootId) { return disable(rootId); }

  function startVerify(rootId, { kind, role, provider, model }) {
    const b = buckets.get(rootId);
    if (!b || !b.enabled || b.inFlight || b.state === FREE_STATES.DETECTING_FULL) return false;
    if (!FREE_ROLES.includes(role) || !provider || !model) return false;
    b.generation += 1;
    const gen = b.generation; const basis = store.get(rootId).revision;
    b.inFlight = "verify"; b.pendingVerify = { kind, role, provider, model, startedAt: now() };
    b.state = FREE_STATES.VERIFYING_RECOVERY; b.basisRevision = basis; stopTimer(b); b.updatedAt = now();
    const ac = new AbortController(); b.abortVerify = ac;
    log(b, "verify_started", { kind, role, provider, model });
    runVerify(rootId, { gen, basis, kind, role, provider, model, signal: ac.signal }).catch((e) => {
      try { if (validRun(b, gen, "verify")) finishVerify(rootId, { gen, kind, role, provider, model, ok: false, reason: safeMsg(e) }); } catch { /* ignore */ }
    });
    return true;
  }
  async function runVerify(rootId, { gen, basis, kind, role, provider, model, signal }) {
    const b = buckets.get(rootId); if (!b) return;
    let rv;
    try {
      const p = providerEnvMaybeDynamic();
      const penv = p && typeof p.then === "function" ? await p : p;
      rv = await detector.verifyPinnedRoute({ provider, model, role, providerEnv: penv, allowed: allowedNow(rootId), fetchImpl, now, timeoutMs, smokeTimeoutMs, signal, dynamicProbe });
    } catch (e) { rv = { ok: false, reason: safeMsg(e) }; }
    if (!validRun(b, gen, "verify")) return;
    if (store.get(rootId).revision !== basis) { // pin changed while verifying: discard (onPinChanged normally bumped generation)
      b.inFlight = null; b.abortVerify = null; b.pendingVerify = null; b.state = FREE_STATES.DEGRADED_FAST_WATCH; recompute(rootId); return;
    }
    finishVerify(rootId, { gen, kind, role, provider, model, ok: rv?.ok === true, reason: rv?.reason ?? null });
  }
  function finishVerify(rootId, { gen, kind, role, provider, model, ok, reason }) {
    const b = buckets.get(rootId); if (!b || b.generation !== gen || !b.enabled || b.inFlight !== "verify") return;
    const snap = store.get(rootId); const pin = snap.roles[role]?.pin ?? null;
    if (kind === "manual" && (!pin || pin.provider !== provider || pin.model !== model)) {
      b.inFlight = null; b.abortVerify = null; b.pendingVerify = null; b.state = FREE_STATES.DEGRADED_FAST_WATCH; recompute(rootId); return;
    }
    if (kind === "auto" && pin) { // role became manually pinned while verifying: never apply auto result to a manual pin
      b.inFlight = null; b.abortVerify = null; b.pendingVerify = null; b.state = FREE_STATES.DEGRADED_FAST_WATCH; recompute(rootId); return;
    }
    if (ok) {
      upsertRoute(b, { provider, model, roles: [role], at: now(), source: kind === "manual" ? "manual-verify" : "auto-verify" });
      b.lastError = null; b.verifyError = null; delete b.manualVerifyFailures[role];
      log(b, "verify_ok", { kind, role, provider, model });
    } else {
      b.verifyError = { code: "free_verify_failed", role, provider, model, reason: reason ?? "verify_failed", at: now() };
      if (kind === "manual") b.manualVerifyFailures[role] = reason ?? "verify_failed";
      if (kind === "auto") b.cooldownUntil = now() + cooldownMs;
      log(b, "verify_failed", { kind, role, provider, model, reason: reason ?? "verify_failed" });
    }
    b.inFlight = null; b.abortVerify = null; b.pendingVerify = null; b.basisRevision = snap.revision;
    b.state = FREE_STATES.DEGRADED_FAST_WATCH; b.updatedAt = now();
    recompute(rootId);
  }

  function pickCandidate(b) {
    const ok = b.candidates.filter(c => c.probeState === "ok" || c.probeState === "skipped");
    return ok.length ? ok[ok.length - 1] : null;
  }
  function sanitizeFast(res) {
    const results = {};
    for (const [p, r] of Object.entries(res?.results ?? {})) results[p] = { status: r?.status ?? "unknown", reason: r?.reason ?? null, freeCount: r?.freeCount ?? 0, eligible: r?.eligible ?? 0 };
    return {
      at: now(), durationMs: res?.durationMs ?? null, anyUnknown: res?.anyUnknown === true, results,
      candidates: (res?.candidates ?? []).map(c => ({ provider: c.provider, model: c.model, parametersB: c.parametersB ?? null, probeState: c.probe?.state ?? "skipped" })),
      allowedStatus: res?.allowedStatus ?? null,
    };
  }
  async function tickFast(rootId) {
    const b = buckets.get(rootId);
    if (!b || !b.enabled || b.state !== FREE_STATES.DEGRADED_FAST_WATCH) { if (b) stopTimer(b); return; }
    if (b.inFlight) return; // single-flight; no catch-up
    const gen = b.generation;
    b.inFlight = "fast"; const ac = new AbortController(); b.abortFast = ac;
    let res;
    try {
      const p = providerEnvMaybeDynamic();
      const penv = p && typeof p.then === "function" ? await p : p;
      res = await detector.fastCheck({ providerEnv: penv, allowed: allowedNow(rootId), fetchImpl, now, timeoutMs: Math.min(timeoutMs, 25000), probeTimeoutMs: Math.min(smokeTimeoutMs, 60000), maxProbes, signal: ac.signal, dynamicProbe });
    } catch (e) { res = { results: {}, candidates: [], anyUnknown: true, error: safeMsg(e) }; }
    if (!b.enabled || b.generation !== gen || b.inFlight !== "fast") return; // cancelled / pin changed / disposed: late result discarded
    b.inFlight = null; b.abortFast = null;
    if (b.state !== FREE_STATES.DEGRADED_FAST_WATCH) return;
    b.lastCheckAt = now(); b.nextCheckAt = now() + fastIntervalMs; b.fastChecks += 1;
    b.lastFast = sanitizeFast(res);
    // Only keep candidates that are actually currently free-evidence eligible and allowed; never alter pins/verified.
    for (const c of (res.candidates ?? [])) {
      if (!isRouteAllowed({ provider: c.provider, model: c.model }, allowedNow(rootId))) continue;
      const existing = b.candidates.find(x => x.provider === c.provider && x.model === c.model);
      const item = { provider: c.provider, model: c.model, parametersB: c.parametersB ?? null, probeState: c.probe?.state ?? "skipped", at: now() };
      if (existing) Object.assign(existing, item); else b.candidates.push(item);
    }
    if (b.candidates.length > 20) b.candidates.splice(0, b.candidates.length - 20);
    b.updatedAt = now();
    log(b, "fast_check", { results: Object.fromEntries(Object.entries(b.lastFast.results).map(([p, r]) => [p, r.status])), candidates: b.candidates.length, anyUnknown: b.lastFast.anyUnknown });
    // Automatic recovery for still-default (no manual pin) roles only; manual pins are never auto-replaced or auto-queued.
    const snap = store.get(rootId); const allowed = allowedNow(rootId); const t = now();
    const hourly = b.autoVerifyTimes.filter(x => x > t - 3600_000).length;
    if (t >= b.cooldownUntil && hourly < maxAutoVerifyPerHour) {
      const target = FREE_ROLES.find(role => { const pin = snap.roles[role]?.pin ?? null; return !pin && !autoRouteFor(b, role, allowed); });
      const cand = target ? pickCandidate(b) : null;
      if (target && cand) {
        b.autoVerifyTimes.push(t);
        if (startVerify(rootId, { kind: "auto", role: target, provider: cand.provider, model: cand.model })) return;
      }
    }
    // No verification started: arm next tick (already armed by interval; ensure timer).
  }

  function startRevalidate(rootId, { role = null } = {}) {
    const b = buckets.get(rootId);
    if (!b || !b.enabled) return { ...view(rootId), ok: false, code: "free_prw_not_enabled" };
    if (b.inFlight) return { ...view(rootId), ok: false, code: "free_verify_in_progress" };
    if (role !== null && role !== undefined && !FREE_ROLES.includes(role)) return { ...view(rootId), ok: false, code: "free_role_invalid" };
    const snap = store.get(rootId); const allowed = allowedNow(rootId);
    const targets = [];
    for (const r of (role ? [role] : FREE_ROLES)) {
      const pin = snap.roles[r]?.pin ?? null;
      if (pin) {
        if (role || !hasVerifiedRoute(b, r, pin, allowed)) targets.push({ kind: "manual", role: r, provider: pin.provider, model: pin.model });
      } else {
        const current = autoRouteFor(b, r, allowed);
        const cand = pickCandidate(b);
        const route = current ?? (cand ? { provider: cand.provider, model: cand.model } : null);
        if (route && (role || !current)) targets.push({ kind: "auto", role: r, provider: route.provider, model: route.model });
      }
    }
    if (!targets.length) return { ...view(rootId), ok: false, code: "free_no_revalidate_target" };
    // 显式重新验证时重新读取 providerEnv，发现后来新增的 provider
    try { refreshProviderEnv(); } catch { /* ignore */ }
    b.generation += 1; const gen = b.generation; const basis = snap.revision;
    b.inFlight = "verify"; b.state = FREE_STATES.VERIFYING_RECOVERY; b.basisRevision = basis; b.pendingVerify = { kind: "revalidate", roles: targets.map(t => t.role), startedAt: now() }; stopTimer(b); b.updatedAt = now();
    const ac = new AbortController(); b.abortVerify = ac;
    log(b, "revalidate_started", { roles: targets.map(t => t.role) });
    (async () => {
      const results = [];
      for (const t of targets) {
        if (!validRun(b, gen, "verify") || ac.signal.aborted) return;
        if (store.get(rootId).revision !== basis) break;
        let rv;
        try {
          const p = providerEnvMaybeDynamic();
          const penv = p && typeof p.then === "function" ? await p : p;
          rv = await detector.verifyPinnedRoute({ provider: t.provider, model: t.model, role: t.role, providerEnv: penv, allowed: allowedNow(rootId), fetchImpl, now, timeoutMs, smokeTimeoutMs, signal: ac.signal, dynamicProbe });
        }
        catch (e) { rv = { ok: false, reason: safeMsg(e) }; }
        if (!validRun(b, gen, "verify") || ac.signal.aborted) return;
        if (store.get(rootId).revision !== basis) break;
        results.push({ role: t.role, provider: t.provider, model: t.model, ok: rv?.ok === true, reason: rv?.reason ?? null });
        if (rv?.ok === true) upsertRoute(b, { provider: t.provider, model: t.model, roles: [t.role], at: now(), source: "revalidate" });
        else { b.verifyError = { code: "free_verify_failed", role: t.role, provider: t.provider, model: t.model, reason: rv?.reason ?? "verify_failed", at: now() }; if (t.kind === "manual") b.manualVerifyFailures[t.role] = rv?.reason ?? "verify_failed"; }
      }
      if (!validRun(b, gen, "verify")) return;
      if (store.get(rootId).revision !== basis) {
        b.inFlight = null; b.abortVerify = null; b.pendingVerify = null; b.state = FREE_STATES.DEGRADED_FAST_WATCH; recompute(rootId); return;
      }
      b.inFlight = null; b.abortVerify = null; b.pendingVerify = null; b.basisRevision = store.get(rootId).revision;
      b.state = FREE_STATES.DEGRADED_FAST_WATCH; b.updatedAt = now();
      log(b, "revalidate_finished", { results: results.map(r => ({ role: r.role, ok: r.ok, reason: r.reason })) });
      recompute(rootId);
    })().catch(() => { try { if (validRun(b, gen, "verify")) { b.inFlight = null; b.abortVerify = null; b.pendingVerify = null; b.state = FREE_STATES.DEGRADED_FAST_WATCH; recompute(rootId); } } catch { /* ignore */ } });
    return { ok: true, ...view(rootId) };
  }

  /** Called by the HTTP pin endpoint after the store pin changed. */
  function onPinChanged(rootId) {
    const b = buckets.get(rootId);
    if (!b || !b.enabled) return view(rootId);
    const rev = store.get(rootId).revision;
    if (b.state === FREE_STATES.DETECTING_FULL) {
      try { b.abortDetect?.abort?.(); } catch { /* ignore */ }
      b.generation += 1; b.abortDetect = null; b.basisRevision = rev;
      log(b, "detect_restart_pin_changed"); startEnableDetection(rootId); return view(rootId);
    }
    try { b.abortVerify?.abort?.(); } catch { /* ignore */ }
    b.generation += 1; b.inFlight = null; b.abortVerify = null; b.pendingVerify = null; b.basisRevision = rev; b.lastError = null;
    b.state = FREE_STATES.DEGRADED_FAST_WATCH; stopTimer(b);
    recompute(rootId);
    const snap = store.get(rootId); const allowed = allowedNow(rootId);
    const target = FREE_ROLES.find(r => {
      const p = snap.roles[r]?.pin ?? null;
      return p && !hasVerifiedRoute(b, r, p, allowed) && b.candidates.some(c => c.provider === p.provider && c.model === p.model);
    });
    if (target) startVerify(rootId, { kind: "manual", role: target, provider: snap.roles[target].pin.provider, model: snap.roles[target].pin.model });
    return view(rootId);
  }

  /** Called by route observation (pre-step) and child lifecycle callbacks. */
  function onObserved(info, prev) {
    try {
      const b = buckets.get(info?.rootId);
      if (!b || !b.enabled) return;
      if (!info.role || !info.route) return;
      const allowed = allowedNow(b.rootId);
      const qualified = hasVerifiedRoute(b, info.role, info.route, allowed);
      if (!qualified) {
        const assigned = info.assigned;
        if (assigned && assigned.provider && assigned.model) {
          const k = rk(info.role, assigned);
          const wasVerified = b.verifiedRoutes.some(v => v.provider === assigned.provider && v.model === assigned.model && v.roles.includes(info.role));
          if (wasVerified && !b.invalidated.has(k)) {
            b.invalidated.add(k);
            log(b, "plan_invalidated", { role: info.role, assigned: { provider: assigned.provider, model: assigned.model }, observed: { provider: info.route.provider, model: info.route.model } });
          }
        }
        if (b.state === FREE_STATES.FREE_SILENT || b.state === FREE_STATES.DEGRADED_FAST_WATCH) {
          b.state = FREE_STATES.DEGRADED_FAST_WATCH; startTimer(b); b.updatedAt = now();
        } else if (b.state === FREE_STATES.VERIFYING_RECOVERY) {
          // keep verifying; do not silently flip state
        }
      } else if (b.state === FREE_STATES.DEGRADED_FAST_WATCH) {
        const snap = store.get(b.rootId);
        if (badRoles(b, snap, allowed).size === 0) { b.state = FREE_STATES.FREE_SILENT; stopTimer(b); b.updatedAt = now(); }
      }
    } catch { /* observer callback must never throw */ }
  }
  function onChildDisposed(info) {
    try { const b = buckets.get(info?.rootId); if (b && b.enabled) recompute(b.rootId); } catch { /* ignore */ }
  }
  /**
   * Observed failure of a PRW child (from Host errorObserver; rate_limit/timeout/auth/server/network, non-tool errors).
   * Only a currently verified FREE route for that role is invalidated, so the next new dispatch may use the paid fallback.
   * Manual pins keep priority (pin stays selected; never auto-switched to paid); a paid-route failure only records an honest
   * lastPaidFailure notice — it never tries another paid model and never edits the paid fallback file.
   */
  function onChildFailure(info) {
    try {
      const b = buckets.get(info?.rootId);
      if (!b || !b.enabled) return false;
      const role = info?.role;
      if (!FREE_ROLES.includes(role)) return false;
      if (info?.toolError === true) return false;
      if (!["rate_limit", "timeout", "auth", "server", "network"].includes(info?.errorClass)) return false;
      const route = info?.route && typeof info.route.provider === "string" && typeof info.route.model === "string" && info.route.provider && info.route.model
        ? { provider: info.route.provider, model: info.route.model } : null;
      if (!route) return false;
      // Dispatch source (assigned.source) is authoritative: paid-fallback children must never invalidate a free route
      // and must stay "non-qualified in flight" even when the paid route equals a verified free route. Fall back to the
      // observer's assigned record by childId when a caller only passed the route.
      let source = typeof info?.source === "string" && info.source ? info.source : null;
      if (!source && typeof info?.childId === "string" && info.childId) {
        try {
          const hit = (observerSnapshot(b.rootId).children?.[role] ?? []).find(c => c && c.agentId === info.childId);
          if (hit && hit.assigned && typeof hit.assigned.source === "string") source = hit.assigned.source;
        } catch { /* ignore */ }
      }
      if (source === "paid_fallback") {
        // Paid fallback child failure: record honestly, never chain other paid models, never rewrite the saved route,
        // never invalidate a (possibly identical) verified free route.
        b.lastPaidFailure = { role, provider: route.provider, model: route.model, errorClass: info.errorClass, httpStatus: info.httpStatus ?? null, at: now(), message: "Paid fallback failed; other paid models are not tried automatically" };
        log(b, "paid_fallback_failed", { role, provider: route.provider, model: route.model, rootId: b.rootId, errorClass: info.errorClass, httpStatus: info.httpStatus ?? null, source });
        b.updatedAt = now();
        return true;
      }
      const allowed = allowedNow(b.rootId);
      const paidNow = paidState(b.rootId, allowed, false);
      // Legacy/compat path when no dispatch source was recorded: a failure on the saved paid route with no pin and no
      // auto free route is a paid failure. Explicit non-paid sources ("free"/"verified"/"manual") never take this branch.
      if (source === null && paidNow && paidNow.route && paidNow.route.provider === route.provider && paidNow.route.model === route.model) {
        const autoFree = autoRouteFor(b, role, allowed);
        const pin = store.get(b.rootId)?.roles?.[role]?.pin ?? null;
        if (!autoFree && !pin) {
          b.lastPaidFailure = { role, provider: route.provider, model: route.model, errorClass: info.errorClass, httpStatus: info.httpStatus ?? null, at: now(), message: "Paid fallback failed; other paid models are not tried automatically" };
          log(b, "paid_fallback_failed", { role, provider: route.provider, model: route.model, rootId: b.rootId, errorClass: info.errorClass, httpStatus: info.httpStatus ?? null });
          b.updatedAt = now();
          return true;
        }
      }
      const verifiedHit = b.verifiedRoutes.some(v => v.provider === route.provider && v.model === route.model && Array.isArray(v.roles) && v.roles.includes(role));
      if (!verifiedHit) return false;
      const k = rk(role, route);
      b.lastFreeFailure = { role, provider: route.provider, model: route.model, errorClass: info.errorClass, httpStatus: info.httpStatus ?? null, at: now() };
      if (!b.invalidated.has(k)) {
        b.invalidated.add(k);
        log(b, "free_route_failed", { role, provider: route.provider, model: route.model, rootId: b.rootId, errorClass: info.errorClass, httpStatus: info.httpStatus ?? null });
      }
      if (b.state === FREE_STATES.FREE_SILENT || b.state === FREE_STATES.DEGRADED_FAST_WATCH) { b.state = FREE_STATES.DEGRADED_FAST_WATCH; startTimer(b); b.updatedAt = now(); }
      // While DETECTING_FULL/VERIFYING_RECOVERY keep that state (the invalidated route is not auto-used; next dispatch falls to paid fallback).
      return true;
    } catch { return false; }
  }
  function noteSpawn(rootId, { childId, role, route, source }) {
    try { if (childId && route) observer?.setAssigned?.(childId, { rootId, role, provider: route.provider, model: route.model, source: source ?? null }); } catch { /* ignore */ }
  }

  /** Dispatch resolution: manual pin > verified free auto > saved paid fallback (free enabled, may charge) > block; default only when free is OFF. */
  function resolveDispatch(rootId, role) {
    const b = buckets.get(rootId);
    const snap = store.get(rootId);
    const pin = snap.roles[role]?.pin ?? null;
    const allowed = allowedNow(rootId);
    // Re-sample live allowedModels/observations at the dispatch point so state cannot stay stale after a whitelist shrink.
    if (b && b.enabled && b.state !== FREE_STATES.DETECTING_FULL && b.state !== FREE_STATES.VERIFYING_RECOVERY) recompute(rootId);
    if (pin) {
      if (!isRouteAllowed(pin, allowed)) return { ok: false, code: "PRW_DELEGATE_MODEL_UNAVAILABLE", reason: `manual model for ${role} is not in the live allowedModels list` };
      const verified = !!b && b.enabled && hasVerifiedRoute(b, role, pin, allowed);
      return { ok: true, source: verified ? "verified" : "manual", route: { provider: pin.provider, model: pin.model }, verified, freePrw: !!b && b.enabled };
    }
    if (!b || !b.enabled) return { ok: true, source: "default", route: null, verified: false, freePrw: false };
    const route = autoRouteFor(b, role, allowed);
    if (route && isRouteAllowed(route, allowed)) return { ok: true, source: "free", route, verified: true, freePrw: true };
    const paid = paidState(rootId, allowed, true);
    if (paid && paid.available) {
      log(b, "paid_fallback_dispatch", { role, provider: paid.route.provider, model: paid.route.model, rootId, state: b.state, reason: b.paidFallbackReason?.code ?? paid.reason ?? "free_route_unavailable" });
      return { ok: true, source: "paid_fallback", route: { ...paid.route }, verified: false, paid: true, paidFallback: true, freePrw: true, degraded: true };
    }
    let code = "PRW_DELEGATE_FREE_ROUTE_UNAVAILABLE";
    const why = b.state === FREE_STATES.DETECTING_FULL ? "free detection is still running" : b.state === FREE_STATES.VERIFYING_RECOVERY ? "free route re-verification is running" : (b.state === FREE_STATES.DEGRADED_FAST_WATCH ? "this role has no valid verified-free route (degraded fast-watch)" : "no verified-free route for this role");
    let paidWhy = "";
    if (!paid) paidWhy = "; no paid fallback configured";
    else if (paid.state === "ready" && !paid.allowed) { code = "PRW_DELEGATE_PAID_FALLBACK_UNAVAILABLE"; paidWhy = `; saved paid fallback ${paid.route.provider}/${paid.route.model} is not in the live allowedModels list`; }
    else if (paid.state === "corrupt") { code = "PRW_DELEGATE_PAID_FALLBACK_UNAVAILABLE"; paidWhy = "; saved paid fallback state is corrupt (not modified; set it again via API)"; }
    else if (paid.state === "error") { code = "PRW_DELEGATE_PAID_FALLBACK_UNAVAILABLE"; paidWhy = `; paid fallback state unavailable (${paid.error ?? paid.reason ?? "error"})`; }
    else if (paid.state === "missing") paidWhy = "; no paid fallback snapshot yet" + (paid.reason ? ` (${paid.reason})` : "");
    return { ok: false, code, reason: `PRW delegation blocked for ${role}: ${why}${paidWhy}. Wait for verification, choose a manual model, set a paid fallback model, or turn free PRW off; PRW never silently falls back to a default route and never chains other paid models.` };
  }

  function stateLabel(st) {
    return ({ OFF: "Off (default/manual)", DETECTING_FULL: "Full detection in progress (unverified, no free claim)", FREE_SILENT: "Free first is active (silent: zero scans / no timers)", DEGRADED_FAST_WATCH: "Degraded · fast check every 300s (not all roles free)", VERIFYING_RECOVERY: "Recovery verification in progress" })[st] ?? st;
  }
  function emptyView(rootId) {
    return view(rootId);
  }
  function view(rootId) {
    const b = buckets.get(rootId);
    const snap = store.get(rootId);
    const allowed = allowedNow(rootId);
    const os = observerSnapshot(rootId);
    let state = b?.enabled ? b.state : FREE_STATES.OFF;
    if (b?.enabled && (state === FREE_STATES.FREE_SILENT || state === FREE_STATES.DEGRADED_FAST_WATCH)) {
      // Derive the honest display state from live allowedModels/observer evidence without side effects.
      state = badRoles(b, snap, allowed).size ? FREE_STATES.DEGRADED_FAST_WATCH : FREE_STATES.FREE_SILENT;
    }
    // Read-only paid fallback status: view()/GET never initialize or write the persisted snapshot.
    const paid = paidState(rootId, allowed, false);
    const roles = {};
    for (const role of FREE_ROLES) {
      const pin = snap.roles[role]?.pin ?? null;
      const pinAllowed = pin ? isRouteAllowed(pin, allowed) : false;
      const autoRoute = !pin && b?.enabled ? autoRouteFor(b, role, allowed) : null;
      const verified = pin ? (!!b && b.enabled && pinAllowed && hasVerifiedRoute(b, role, pin, allowed)) : !!autoRoute;
      const usesPaid = !pin && !autoRoute && !!b?.enabled && !!paid?.available;
      const source = pin ? (verified ? "verified" : "manual") : (autoRoute ? "free" : (usesPaid ? "paid_fallback" : "default"));
      const effective = pin ? { ...pin } : (autoRoute ? { ...autoRoute } : (usesPaid ? { ...paid.route } : null));
      const observed = (os.children?.[role] ?? []).filter(c => c.route).map(c => ({ provider: c.route.provider, model: c.route.model, source: c.source }));
      let note;
      if (pin) note = !pinAllowed ? "Manual pin · not in live allowedModels, cannot dispatch" : verified ? "Manual pin · verified free (applies to new dispatches)" : `Manual pin · not verified free${b?.manualVerifyFailures?.[role] ? ` (verification failed: ${b.manualVerifyFailures[role]})` : ""} (triggers degraded fast watch; never replaced automatically)`;
      else if (autoRoute) note = "Automatic free assignment · verified free (this run; new subagent dispatches only)";
      else if (usesPaid) note = `${paidNoticeText(paid.route)} (free unavailable/unverified; new dispatches only; never passed off as free; on failure retry/reselect/turn off Free PRW)`;
      else if (b?.enabled && state === FREE_STATES.DETECTING_FULL) note = "Detecting · unverified (new dispatches for this role temporarily blocked)";
      else if (b?.enabled && state === FREE_STATES.VERIFYING_RECOVERY) note = "Recovery verifying · unverified (new dispatches for this role temporarily blocked)";
      else if (b?.enabled) note = "Default unverified/invalid (new dispatches for this role blocked; no paid fallback)";
      else note = "Default (DSH native default/inherit; may incur charges)";
      roles[role] = {
        pin, state: pin ? (pinAllowed ? "manual" : "unavailable") : "default", source, effective, verified,
        degraded: !!(b?.enabled) && !verified, observed, note,
        ...(usesPaid ? { paid: true, paidFallback: true } : {}),
      };
    }
    const paidUsed = Object.values(roles).some(r => r.paidFallback === true);
    let paidView = null;
    if (paid || paidFallback) {
      const pstate = paid ?? { state: "error", configured: false, available: false, allowed: false, route: null, source: null, initializedAt: null, updatedAt: null, reason: "state_unavailable", error: "paid_fallback_state_unavailable" };
      let label;
      if (paidUsed) label = "Paid fallback (may incur charges) · degraded";
      else if (pstate.available) label = "Paid fallback configured · standby (may incur charges)";
      else if (pstate.state === "corrupt") label = "Paid fallback state corrupted (unavailable; never rewritten automatically; user can save again to repair)";
      else if (pstate.state === "ready") label = "Paid fallback configured · not in live allowedModels (unavailable)";
      else if (pstate.state === "missing") label = "Paid fallback not configured (no first snapshot yet)";
      else label = "Paid fallback state unavailable";
      paidView = {
        configured: pstate.configured === true, available: pstate.available === true, allowed: pstate.allowed === true, active: paidUsed,
        state: pstate.state, route: pstate.route ? { ...pstate.route } : null, source: pstate.source ?? null,
        initializedAt: pstate.initializedAt ?? null, updatedAt: pstate.updatedAt ?? null,
        reason: (paidUsed && b?.paidFallbackReason) ? { ...b.paidFallbackReason } : (pstate.reason ?? null),
        error: pstate.error ?? null,
        lastFailure: b?.lastPaidFailure ? { ...b.lastPaidFailure } : null,
        label,
        note: "付费兜底仅用于免费 PRW 开启且无有效已验证免费时的新派发（PM/Review/WH）；可能收费；首次快照=初始化时 Lead 当前模型，之后仅用户手动设置可改；只此一条，失败不自动尝试其它付费模型；不写 Lead；手动 pin 优先；不冒充免费。机器级单文件（多根共用首个快照）。",
      };
    }
    return {
      ok: true, rootKey: rootId, writable: true,
      state, enabled: b?.enabled === true, updatedAt: b?.updatedAt ?? null, verifiedAt: b?.verifiedAt ?? null,
      label: paidUsed && state === FREE_STATES.DEGRADED_FAST_WATCH ? "Degraded · Paid fallback (may incur charges) · fast check every 300s for free candidates" : stateLabel(state), kicker: FREE_KICKER,
      roles,
      lead: { readonly: true, route: os.lead?.route ?? null, at: os.lead?.at ?? null, source: os.lead?.source ?? null, note: os.lead?.route ? "Lead 实际路由只读（DSH 原生选择器管理）；PRW 不写/不自动切/不保证免费，请在 /model 或 composer 改" : "当前 Lead 路由暂不可读取；请在 /model 或 composer 查看（PRW 不写/不保证免费）" },
      lastError: b?.lastError ?? null, verifyError: b?.verifyError ?? null, lastCheckAt: b?.lastCheckAt ?? null, nextCheckAt: b?.nextCheckAt ?? null, fastChecks: b?.fastChecks ?? 0,
      lastFast: b?.lastFast ?? null, candidates: (b?.candidates ?? []).map(c => ({ ...c })),
      pendingVerify: b?.pendingVerify ? { ...b.pendingVerify } : null, inFlight: b?.inFlight ?? null,
      manualVerifyFailures: b ? { ...b.manualVerifyFailures } : {},
      verifiedRoutes: (b?.verifiedRoutes ?? []).map(v => ({ provider: v.provider, model: v.model, roles: v.roles.slice(), source: v.source ?? null, at: v.at })),
      invalidated: b ? [...b.invalidated] : [],
      paidFallback: paidView,
      paidFallbackReason: b?.paidFallbackReason ? { ...b.paidFallbackReason } : null,
      lastFreeFailure: b?.lastFreeFailure ? { ...b.lastFreeFailure } : null,
      notes: {
        scope: "免费优先仅作用于 PRW 新派发的 PM/Review/WH 子代理；本次运行有效；关闭/重启回默认。",
        lead: "Lead 始终由 DSH 原生选择器管理；PRW 不写、不自动切换、不保证 Lead 免费。",
        silentBlindSpot: "FREE_SILENT 期间 provider 可能静默转收费，快检不是计费监控；不承诺绝不转收费。",
        degrade: "只有降级态（存在非合格手动 pin/实际路由）才每 300s 快检；快检只出候选/阴性/未知，不授予已验证、不替换手动 pin。",
        paidFallback: "付费兜底（可能收费）只在免费 PRW 开启且手动 pin/已验证免费都不可用时用于新派发；只使用保存的一条路由，失败停报不链式换付费；不写 verifiedRoutes、不冒充免费；GET/view 不写盘，仅 live root 的 enable 或真正需要兜底时首次快照，之后仅用户 API 可改。",
        staleFlag: b?.enabled === true ? false : "若 status.freePrw 仍为 true，那是旧标记，不产生活动 plan、不视为已验证。",
      },
      logs: (b?.logs ?? []).slice(-30),
    };
  }

  function dispose() {
    for (const K of [...buckets.keys()]) {
      const b = buckets.get(K); if (!b) continue;
      b.generation += 1; abortAll(b); stopTimer(b); b.enabled = false; b.state = FREE_STATES.OFF; b.inFlight = null;
    }
    try { observer?.dispose?.(); } catch { /* ignore */ }
  }
  return { enable, disable, cancel, revalidate: startRevalidate, onPinChanged, onObserved, onChildDisposed, onChildFailure, noteSpawn, resolveDispatch, view, recompute, dispose, hasBucket: (K) => buckets.has(K), _state: (K) => { const b = buckets.get(K); return b ? { state: b.state, enabled: b.enabled, generation: b.generation, inFlight: b.inFlight, timer: b.timer !== null, nextCheckAt: b.nextCheckAt } : null; } };
}

/** Process-level singleton so preset-scope delegate and Host routes share one controller. */
export function getSharedFreePrw() { let v = globalThis[SYM]; if (!v || typeof v.enable !== "function") { v = createFreePrwController(); globalThis[SYM] = v; } return v; }
export function resetSharedFreePrw(options = {}) { const v = createFreePrwController(options); globalThis[SYM] = v; return v; }
export function setSharedFreePrw(v) { globalThis[SYM] = v; return v; }
