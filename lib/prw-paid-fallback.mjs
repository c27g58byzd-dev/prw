// Persisted paid fallback model (single route, no credentials).
// - First initialization: snapshot of the Lead's current route at the first real need (free-PRW enable or fallback dispatch);
//   missing file + unavailable route => nothing written, nothing guessed.
// - Afterwards NEVER auto-changed: existing file (valid or corrupt) is never overwritten by ensureInitialized.
// - Only an explicit user set() (Host API, live PRW root, live allowedModels validated) may change it.
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { parseJsonText } from "./prw-json-compat.mjs";
import { defaultPrwHome } from "./prw-consent.mjs";
import { normalizeRoute } from "./prw-model-selection.mjs";

export const PAID_FALLBACK_FILE = "paid-fallback.json";
export const PAID_FALLBACK_SCHEMA_VERSION = 1;

export function paidFallbackFilePath(prwHome = defaultPrwHome()) { return path.join(prwHome, PAID_FALLBACK_FILE); }

function isoAt(nowFn) { let t = Date.now(); try { const v = nowFn(); if (typeof v === "number" && Number.isFinite(v)) t = v; } catch { /* ignore */ } return new Date(t).toISOString(); }

function emptyState(state, reason, error = null) {
  return { state, configured: false, route: null, source: null, initializedAt: null, updatedAt: null, reason, error };
}

/**
 * @param {{ file?: string, prwHome?: string, now?: () => number, getCurrentRoute?: (rootId: string) => any }} options
 */
export function createPaidFallbackStore(options = {}) {
  const file = options.file ? String(options.file) : paidFallbackFilePath(options.prwHome);
  const nowFn = typeof options.now === "function" ? options.now : () => Date.now();
  const getCurrentRoute = typeof options.getCurrentRoute === "function" ? options.getCurrentRoute : () => null;

  /** Read-only status. Never creates directories or files. */
  function peek() {
    let raw;
    try { raw = fs.readFileSync(file, "utf8"); }
    catch (e) {
      if (e && e.code === "ENOENT") return emptyState("missing", "uninitialized");
      return emptyState("error", "read_failed", "paid_fallback_read_failed");
    }
    const parsed = parseJsonText(raw);
    if (!parsed.ok) return emptyState("corrupt", "corrupt", "paid_fallback_state_corrupt");
    const j = parsed.value;
    if (!j || typeof j !== "object" || Array.isArray(j)) return emptyState("corrupt", "corrupt", "paid_fallback_state_corrupt");
    if (j.schemaVersion !== undefined && j.schemaVersion !== PAID_FALLBACK_SCHEMA_VERSION) return emptyState("corrupt", "unsupported_schema", "paid_fallback_state_corrupt");
    const route = normalizeRoute(j.route);
    if (!route) return emptyState("corrupt", "invalid_route", "paid_fallback_state_corrupt");
    return {
      state: "ready", configured: true, route, source: typeof j.source === "string" ? j.source.slice(0, 64) : "unknown",
      initializedAt: typeof j.initializedAt === "string" ? j.initializedAt.slice(0, 40) : null,
      updatedAt: typeof j.updatedAt === "string" ? j.updatedAt.slice(0, 40) : null,
      reason: null, error: null,
    };
  }

  /** Exclusive, never-overwrite creation: temp + hard link (EEXIST => existing wins), fallback to open("wx"). */
  function exclusiveCreate(content) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${randomBytes(4).toString("hex")}`;
    try {
      fs.writeFileSync(tmp, content, "utf8");
      try { fs.linkSync(tmp, file); return { created: true }; }
      catch (e) {
        if (e && e.code === "EEXIST") return { created: false };
        if (!(e && ["EPERM", "ENOTSUP", "EOPNOTSUPP", "EXDEV", "EINVAL"].includes(e.code))) throw e;
      }
      let fd = null;
      try { fd = fs.openSync(file, "wx"); }
      catch (e) { if (e && e.code === "EEXIST") return { created: false }; throw e; }
      try { fs.writeFileSync(fd, content, "utf8"); }
      catch (e) { try { fs.closeSync(fd); fd = null; } catch { /* ignore */ } try { fs.unlinkSync(file); } catch { /* ignore */ } throw e; }
      finally { if (fd !== null) { try { fs.closeSync(fd); } catch { /* ignore */ } } }
      return { created: true };
    } finally { try { fs.unlinkSync(tmp); } catch { /* ignore */ } }
  }

  /**
   * First-initialization only. Existing file (valid/corrupt/unreadable) => returned as-is, never written.
   * Missing file => snapshot current Lead route if available, exclusive-create; otherwise nothing is written.
   */
  function ensureInitialized(rootId) {
    const cur = peek();
    if (cur.state !== "missing") return cur;
    let route = null;
    try { route = normalizeRoute(getCurrentRoute(rootId)); } catch { route = null; }
    if (!route) return { ...cur, reason: "initial_route_unavailable" };
    const t = isoAt(nowFn);
    const doc = { schemaVersion: PAID_FALLBACK_SCHEMA_VERSION, route: { provider: route.provider, model: route.model }, source: "initial_lead_route", initializedAt: t, updatedAt: t };
    try {
      exclusiveCreate(JSON.stringify(doc, null, 2) + "\n");
      return peek();
    } catch (e) {
      const after = peek();
      if (after.state !== "missing") return after;
      return { ...cur, state: "error", reason: "write_failed", error: `paid_fallback_write_failed:${String(e?.code ?? "error").slice(0, 24)}` };
    }
  }

  /** Explicit user set (Host API validates live allowedModels + live-root scope before calling). May repair a corrupt file. */
  function set(route) {
    const p = normalizeRoute(route);
    if (!p) { const e = new Error('route must be {provider, model}'); e.expose = true; e.code = "model_route_invalid"; throw e; }
    const prev = peek();
    const t = isoAt(nowFn);
    const doc = {
      schemaVersion: PAID_FALLBACK_SCHEMA_VERSION, route: { provider: p.provider, model: p.model }, source: "user",
      initializedAt: prev.state === "ready" && prev.initializedAt ? prev.initializedAt : t, updatedAt: t,
    };
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${randomBytes(6).toString("hex")}`;
      try { fs.writeFileSync(tmp, JSON.stringify(doc, null, 2) + "\n", "utf8"); fs.renameSync(tmp, file); }
      catch (e) { try { fs.unlinkSync(tmp); } catch { /* ignore */ } throw e; }
    } catch (e) {
      const err = new Error("paid fallback state could not be saved"); err.expose = true; err.code = "paid_fallback_write_failed"; err.statusCode = 500; throw err;
    }
    return peek();
  }

  return { file, peek, ensureInitialized, set };
}
