// PRW model selection (P1 preview): per-run in-memory per-root pins for PM/Review/WH; Lead is never written by PRW.
import { isPrwRootSessionAgent } from "./prw-auto-advance.mjs";
import { agentPresetId } from "./prw-auto-resume.mjs";

export const MODEL_ROLES = ["PM", "Review", "WH"];
const SYM = Symbol.for("dsh-prw.model-selection.v1");

export function createModelSelectionStore() {
  const roots = new Map();
  function bucket(K) { let b = roots.get(K); if (!b) { b = { revision: 0, roles: { PM: { pin: null }, Review: { pin: null }, WH: { pin: null } }, updatedAt: Date.now() }; roots.set(K, b); } return b; }
  function snapshot(K) { const b = roots.get(K); if (!b) return { revision: 0, roles: { PM: { pin: null }, Review: { pin: null }, WH: { pin: null } }, updatedAt: null }; return JSON.parse(JSON.stringify(b)); }
  return {
    roots,
    get: snapshot,
    setPin(K, role, pin) {
      if (typeof K !== "string" || !K) { const e = new Error("root session key required"); e.expose = true; e.code = "model_scope_unavailable"; throw e; }
      if (!MODEL_ROLES.includes(role)) { const e = new Error("role must be PM, Review or WH"); e.expose = true; e.code = "model_role_invalid"; throw e; }
      const b = bucket(K);
      if (pin === null || pin === undefined) b.roles[role].pin = null;
      else { const p = normalizeRoute(pin); if (!p) { const e = new Error('route must be "default" or {provider, model}'); e.expose = true; e.code = "model_route_invalid"; throw e; } b.roles[role].pin = p; }
      b.revision += 1; b.updatedAt = Date.now();
      return snapshot(K);
    },
    clear() { roots.clear(); },
  };
}
export function getSharedModelSelection() {
  let v = globalThis[SYM];
  if (!v || typeof v.get !== "function" || typeof v.setPin !== "function" || !(v.roots instanceof Map)) { v = createModelSelectionStore(); globalThis[SYM] = v; }
  return v;
}
export function resetSharedModelSelection() { const v = createModelSelectionStore(); globalThis[SYM] = v; return v; }

export function normalizeRoute(v) {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const provider = typeof v.provider === "string" ? v.provider.trim() : "";
  const model = typeof v.model === "string" ? v.model.trim() : "";
  if (!provider || !model || provider.length > 200 || model.length > 200) return null;
  if (/[\u0000-\u001f]/.test(provider + model)) return null;
  return { provider, model };
}
export function allowedRoutesFromCtx(ctx) {
  try {
    const svc = ctx?.get?.("subagentModelSelection");
    if (!svc || typeof svc.allowedRoutes !== "function") return { status: "unavailable", routes: [] };
    const r = svc.allowedRoutes();
    if (r === undefined) return { status: "disabled", routes: [] };
    if (!Array.isArray(r)) return { status: "unavailable", routes: [] };
    const routes = [];
    for (const x of r) { const p = normalizeRoute(x); if (p && !routes.some(y => y.provider === p.provider && y.model === p.model)) routes.push(p); }
    return { status: "ok", routes };
  } catch { return { status: "unavailable", routes: [] }; }
}
export function isRouteAllowed(route, allowed) { return !!route && !!allowed && allowed.status === "ok" && allowed.routes.some(r => r.provider === route.provider && r.model === route.model); }

/** Resolve the unique live PRW root for a request sessionId. Host normalization only (same-user trust boundary). */
export function resolveLiveRoot(hostCtx, sessionId) {
  if (typeof sessionId !== "string" || !sessionId) return { ok: false, reason: "invalid_session" };
  try {
    const agent = hostCtx.get?.("agents")?.get?.(sessionId);
    if (!agent) return { ok: false, reason: "unknown_session" };
    const root = hostCtx.get?.("subagents")?.rootOf?.(agent);
    if (!root || typeof root.id !== "string" || !root.id) return { ok: false, reason: "unknown_root" };
    if (root.session?.header?.id !== root.id) return { ok: false, reason: "not_root" };
    if (!isPrwRootSessionAgent(root)) return { ok: false, reason: "not_prw_root" };
    if (agentPresetId(root, hostCtx) !== "prw-lead") return { ok: false, reason: "not_prw_root" };
    return { ok: true, rootId: root.id, root, isChild: root.id !== sessionId };
  } catch { return { ok: false, reason: "unavailable" }; }
}

export function modelsView(hostCtx, store, live) {
  const allowed = allowedRoutesFromCtx(hostCtx);
  const snap = store.get(live.rootId);
  const roles = {};
  for (const role of MODEL_ROLES) { const pin = snap.roles[role]?.pin ?? null; roles[role] = { pin, state: pin ? (isRouteAllowed(pin, allowed) ? "manual" : "unavailable") : "default" }; }
  return {
    ok: true, rootKey: live.rootId, writable: live.isChild !== true, allowed: allowed.routes, allowedStatus: allowed.status, roles,
    lead: { readonly: true, route: null, note: "当前路由暂不可读取（预览版不含路由观测）；请在 /model 或 composer 查看" },
    free: { state: "unavailable", enabled: false, reason: "免费 PRW 自动检测/免费路由未包含在预览版；不扫描、不调用模型、不宣称免费。" },
  };
}
