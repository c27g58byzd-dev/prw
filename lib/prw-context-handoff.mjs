// Context handoff ("上下文搬家") backend for dsh-prw.
// - Config/state in $DSH_HOME/prw/context-handoff.json (atomic, BOM tolerant, fail-closed on corrupt)
// - Pure naming (deriveMigratedTitle), deterministic HANDOFF.md / HANDOFF.json generation, secret scrubbing
// - Host controller: checks pressure only at agent/turn-stopping + agent/status idle; creates a fresh
//   prw-lead session in the same workspace/route via agents.create + agentPresets.mount, renames it,
//   persists migration state, then wakes it with a followup; old session is preserved and notified.
// No network, no credential values are read or emitted.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { defaultPrwHome, atomicWriteJson } from "./prw-consent.mjs";
import { readJsonFileCompat } from "./prw-json-compat.mjs";
import { redactSecrets, nowPlus8 } from "./prw-progress.mjs";
import { isPrwAutoResumeAgent } from "./prw-auto-resume.mjs";
import {
  isPrwRootSessionAgent, readBoundTasks, taskLastActivityMs, readAutoAdvanceState, autoAdvanceStatePath,
} from "./prw-auto-advance.mjs";
import { readPeakState, evaluatePeak } from "./prw-peak-hours.mjs";
import { resolveLiveRoot } from "./prw-model-selection.mjs";

export const CONTEXT_HANDOFF_FILE = "context-handoff.json";
export const HANDOFF_SCHEMA_VERSION = 1;
export const HANDOFF_MIN_TOKENS = 64000;
export const HANDOFF_MAX_TOKENS = 2000000;
export const HANDOFF_DEFAULT_THRESHOLD_TOKENS = 1000000;
export const HANDOFF_DEFAULT_MAX_TITLE_BYTES = 80;
export const HANDOFF_MAX_AUTO_ATTEMPTS = 3;
export const HANDOFF_FAILURE_BASE_COOLDOWN_MS = 5 * 60 * 1000;
export const HANDOFF_FAILURE_MAX_COOLDOWN_MS = 6 * 60 * 60 * 1000;
export const HANDOFF_SOURCE_KIND = "prw-handoff";
export const HANDOFF_PRESET_ID = "prw-lead";

const ROOT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/;
const RESERVED_KEYS = new Set(["constructor", "prototype", "toString", "valueOf", "hasOwnProperty", "__proto__"]);
const MAX_EVIDENCE_BYTES = 25 * 1024 * 1024;

// ---------- small helpers ----------

function isPlainObject(v) { return v !== null && typeof v === "object" && !Array.isArray(v); }
function own(obj, key) { return obj && Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined; }
function pad2(n) { return String(n).padStart(2, "0"); }

function exposedError(message, code, statusCode) {
  const e = new Error(message);
  e.expose = true;
  if (code) e.code = code;
  if (statusCode) e.statusCode = statusCode;
  return e;
}
function handoffError(code, message, statusCode = 409) {
  const e = new Error(message || code);
  e.expose = true;
  e.code = code;
  e.statusCode = statusCode;
  return e;
}
function withStatus(message, statusCode, code) {
  const e = new Error(message);
  e.expose = true;
  e.statusCode = statusCode;
  if (code) e.code = code;
  return e;
}

export function isSafeHandoffRootId(id) {
  return typeof id === "string" && ROOT_ID_RE.test(id) && !RESERVED_KEYS.has(id);
}

function toDate(value) {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value === "number" && Number.isFinite(value)) { const d = new Date(value); return Number.isNaN(d.getTime()) ? null : d; }
  if (typeof value === "string" && value.trim()) { const d = new Date(value); return Number.isNaN(d.getTime()) ? null : d; }
  return null;
}

export function defaultDshHome(env = process.env) {
  const h = env && env.DSH_HOME && String(env.DSH_HOME).trim() ? String(env.DSH_HOME).trim() : path.join(os.homedir(), ".dsh");
  return h;
}

// Asia/Shanghai is UTC+8 (no DST since 1991). Fixed offset keeps date math deterministic in tests.
function shanghai(date) {
  const d = toDate(date) ?? new Date();
  const t = new Date(d.getTime() + 8 * 3600 * 1000);
  return { y: t.getUTCFullYear(), mo: t.getUTCMonth() + 1, d: t.getUTCDate(), h: t.getUTCHours(), mi: t.getUTCMinutes(), s: t.getUTCSeconds() };
}
export function formatShanghai(date) {
  const p = shanghai(date);
  return `${p.y}-${pad2(p.mo)}-${pad2(p.d)} ${pad2(p.h)}:${pad2(p.mi)}:${pad2(p.s)} +08:00`;
}
function shanghaiStamp(date) {
  const p = shanghai(date);
  return `${p.y}${pad2(p.mo)}${pad2(p.d)}-${pad2(p.h)}${pad2(p.mi)}${pad2(p.s)}`;
}

// ---------- config / state ----------

export function defaultHandoffConfig() {
  return {
    schemaVersion: HANDOFF_SCHEMA_VERSION,
    enabled: true,
    thresholdTokens: HANDOFF_DEFAULT_THRESHOLD_TOKENS,
    minTokens: HANDOFF_MIN_TOKENS,
    maxTokens: HANDOFF_MAX_TOKENS,
    lastHandoff: null,
    migratedRoots: {},
    failures: {},
    updatedAt: null,
  };
}

export function validateThresholdTokens(v) {
  return Number.isInteger(v) && v >= HANDOFF_MIN_TOKENS && v <= HANDOFF_MAX_TOKENS;
}

function normalizeMigratedEntry(v) {
  if (!isPlainObject(v)) return null;
  if (typeof v.newSessionId !== "string" || !v.newSessionId) return null;
  if (typeof v.title !== "string" || !v.title) return null;
  if (typeof v.at !== "string" || !v.at) return null;
  const e = { newSessionId: v.newSessionId, title: v.title, at: v.at };
  if (v.oldTitle === undefined || v.oldTitle === null) e.oldTitle = null;
  else if (typeof v.oldTitle === "string") e.oldTitle = v.oldTitle;
  else return null;
  for (const k of ["handoffFile", "handoffJson", "taskDir", "workspace"]) {
    if (v[k] === undefined) continue;
    if (typeof v[k] !== "string") return null;
    e[k] = v[k];
  }
  if (v.followupDelivered !== undefined) {
    if (typeof v.followupDelivered !== "boolean") return null;
    e.followupDelivered = v.followupDelivered;
  }
  return e;
}

function normalizeFailureEntry(v) {
  if (!isPlainObject(v)) return null;
  if (!Number.isFinite(v.at) || v.at <= 0) return null;
  if (!Number.isInteger(v.count) || v.count < 1) return null;
  if (typeof v.code !== "string" || !v.code) return null;
  if (v.message !== undefined && typeof v.message !== "string") return null;
  if (v.halted !== undefined && typeof v.halted !== "boolean") return null;
  return { at: v.at, code: v.code, message: v.message ?? "", count: v.count, halted: v.halted === true || v.count >= HANDOFF_MAX_AUTO_ATTEMPTS };
}

function normalizeLastHandoff(h) {
  if (!isPlainObject(h)) return null;
  for (const k of ["rootId", "newSessionId", "newTitle", "at", "handoffFile", "handoffJson", "taskDir"]) {
    if (typeof h[k] !== "string" || !h[k]) return null;
  }
  if (h.oldTitle !== undefined && h.oldTitle !== null && typeof h.oldTitle !== "string") return null;
  if (!isSafeHandoffRootId(h.rootId)) return null;
  return {
    rootId: h.rootId, oldSessionId: h.rootId, newSessionId: h.newSessionId, newTitle: h.newTitle,
    oldTitle: h.oldTitle ?? null, at: h.at, handoffFile: h.handoffFile, handoffJson: h.handoffJson, taskDir: h.taskDir,
  };
}

/**
 * Strict fail-closed normalization. Any malformed migratedRoots/failures/lastHandoff entry makes the
 * whole config corrupt: a "migrated" marker is never silently dropped (once-only semantics).
 */
export function normalizeHandoffConfig(raw) {
  if (!isPlainObject(raw)) return { ok: false, error: "config must be a JSON object" };
  if (raw.schemaVersion !== undefined && raw.schemaVersion !== 1) return { ok: false, error: "unsupported schemaVersion" };
  let enabled = true;
  if (raw.enabled !== undefined) {
    if (typeof raw.enabled !== "boolean") return { ok: false, error: "enabled must be boolean" };
    enabled = raw.enabled;
  }
  let thresholdTokens = HANDOFF_DEFAULT_THRESHOLD_TOKENS;
  if (raw.thresholdTokens !== undefined) {
    if (!validateThresholdTokens(raw.thresholdTokens)) return { ok: false, error: "thresholdTokens must be an integer between 64000 and 2000000" };
    thresholdTokens = raw.thresholdTokens;
  }
  const migratedRoots = {};
  const rawMig = raw.migratedRoots === undefined ? {} : raw.migratedRoots;
  if (!isPlainObject(rawMig)) return { ok: false, error: "migratedRoots must be an object" };
  for (const [rid, v] of Object.entries(rawMig)) {
    if (!isSafeHandoffRootId(rid)) return { ok: false, error: "invalid migratedRoots key" };
    const entry = normalizeMigratedEntry(v);
    if (!entry) return { ok: false, error: "invalid migratedRoots entry" };
    migratedRoots[rid] = entry;
  }
  const failures = {};
  const rawFail = raw.failures === undefined ? {} : raw.failures;
  if (!isPlainObject(rawFail)) return { ok: false, error: "failures must be an object" };
  for (const [rid, v] of Object.entries(rawFail)) {
    if (!isSafeHandoffRootId(rid)) return { ok: false, error: "invalid failures key" };
    const entry = normalizeFailureEntry(v);
    if (!entry) return { ok: false, error: "invalid failures entry" };
    failures[rid] = entry;
  }
  let lastHandoff = null;
  if (raw.lastHandoff !== undefined && raw.lastHandoff !== null) {
    lastHandoff = normalizeLastHandoff(raw.lastHandoff);
    if (!lastHandoff) return { ok: false, error: "invalid lastHandoff" };
  }
  let updatedAt = null;
  if (raw.updatedAt !== undefined && raw.updatedAt !== null) {
    if (typeof raw.updatedAt !== "number" || !Number.isFinite(raw.updatedAt)) return { ok: false, error: "invalid updatedAt" };
    updatedAt = raw.updatedAt;
  }
  return {
    ok: true,
    config: {
      schemaVersion: HANDOFF_SCHEMA_VERSION, enabled, thresholdTokens,
      minTokens: HANDOFF_MIN_TOKENS, maxTokens: HANDOFF_MAX_TOKENS,
      lastHandoff, migratedRoots, failures, updatedAt,
    },
  };
}

export function contextHandoffPath(prwHome = defaultPrwHome()) { return path.join(String(prwHome), CONTEXT_HANDOFF_FILE); }

/** Read context-handoff.json with BOM/corrupt tolerance. Missing/corrupt fall back to defaults WITHOUT rewriting. */
export function readHandoffState(prwHome = defaultPrwHome()) {
  const file = contextHandoffPath(prwHome);
  const r = readJsonFileCompat(file);
  if (r.ok) {
    const norm = normalizeHandoffConfig(r.value);
    if (norm.ok) return { status: "ok", config: norm.config, file };
    return { status: "corrupt", config: defaultHandoffConfig(), error: norm.error, file };
  }
  if (r.missing) return { status: "missing", config: defaultHandoffConfig(), file };
  const unreadable = typeof r.error === "string" && r.error.startsWith("读取失败");
  return { status: unreadable ? "unreadable" : "corrupt", config: defaultHandoffConfig(), error: r.error, file };
}
export function getHandoffConfig(prwHome = defaultPrwHome()) { return readHandoffState(prwHome).config; }

const CORRUPT_WRITE_MESSAGE = "context-handoff.json 损坏或无法读取，已回退默认配置；为避免覆盖损坏文件或丢失已迁移标记，本次未写入。请修复或删除后重试。";

/** Read-modify-write atomically. Corrupt/unreadable files are never overwritten. */
export function patchHandoffConfig(prwHome, mutator, { now = Date.now() } = {}) {
  const state = readHandoffState(prwHome);
  if (state.status === "corrupt" || state.status === "unreadable") {
    throw exposedError(CORRUPT_WRITE_MESSAGE, "context_handoff_corrupt", 409);
  }
  const rawRead = readJsonFileCompat(state.file);
  const rawBase = rawRead.ok && isPlainObject(rawRead.value) ? rawRead.value : {};
  let draft = structuredClone(state.config);
  if (typeof mutator === "function") { const out = mutator(draft); if (out && typeof out === "object") draft = out; }
  const norm = normalizeHandoffConfig(draft);
  if (!norm.ok) throw exposedError(`context-handoff 配置无效：${norm.error}`, "context_handoff_config_invalid", 400);
  const ts = typeof now === "number" && Number.isFinite(now) ? now : Date.now();
  const out = { ...rawBase, ...norm.config, schemaVersion: HANDOFF_SCHEMA_VERSION, minTokens: HANDOFF_MIN_TOKENS, maxTokens: HANDOFF_MAX_TOKENS, updatedAt: ts };
  atomicWriteJson(state.file, out);
  return { ...norm.config, updatedAt: ts };
}

/** Validate + persist user settings (enabled / thresholdTokens). Clears the caller root's failure state. */
export function setHandoffSettings(prwHome, patch = {}, { now = Date.now(), rootId = null } = {}) {
  if (!isPlainObject(patch)) throw exposedError("patch must be an object", "context_handoff_settings_invalid", 400);
  const hasEnabled = patch.enabled !== undefined;
  const hasThreshold = patch.thresholdTokens !== undefined;
  if (!hasEnabled && !hasThreshold) throw exposedError("enabled or thresholdTokens is required", "context_handoff_settings_empty", 400);
  if (hasEnabled && typeof patch.enabled !== "boolean") throw exposedError("enabled must be boolean", "context_handoff_enabled_invalid", 400);
  if (hasThreshold && !validateThresholdTokens(patch.thresholdTokens)) throw exposedError("thresholdTokens must be an integer between 64000 and 2000000", "context_handoff_threshold_invalid", 400);
  return patchHandoffConfig(prwHome, (c) => {
    if (hasEnabled) c.enabled = patch.enabled;
    if (hasThreshold) c.thresholdTokens = patch.thresholdTokens;
    if (rootId && isSafeHandoffRootId(rootId)) delete c.failures[rootId];
    return c;
  }, { now });
}

export function failureCooldownMs(count) {
  const n = Number.isInteger(count) && count > 0 ? count : 1;
  return Math.min(HANDOFF_FAILURE_BASE_COOLDOWN_MS * Math.pow(2, n - 1), HANDOFF_FAILURE_MAX_COOLDOWN_MS);
}

export function isFailureBlocking(failure, nowMs) {
  if (!failure) return null;
  if (failure.halted === true || (Number.isInteger(failure.count) && failure.count >= HANDOFF_MAX_AUTO_ATTEMPTS)) return "failure_halted";
  if (Number.isFinite(nowMs) && nowMs < failure.at + failureCooldownMs(failure.count)) return "failure_cooldown";
  return null;
}

export function nextHandoffFailure(prev, { code = "handoff_failed", message = "", now = Date.now() } = {}) {
  const count = Math.min((prev && Number.isInteger(prev.count) && prev.count > 0 ? prev.count : 0) + 1, 999);
  return {
    at: now, code: String(code || "handoff_failed").slice(0, 80),
    message: String(message || "").slice(0, 300), count, halted: count >= HANDOFF_MAX_AUTO_ATTEMPTS,
  };
}

/** Try to persist a failure record; always returns the next record (caller keeps an in-memory mirror). */
export function recordHandoffFailure(prwHome, rootId, { code = "handoff_failed", message = "", now = Date.now(), prev = null } = {}) {
  if (!isSafeHandoffRootId(rootId)) return null;
  const state = readHandoffState(prwHome);
  const base = prev ?? (state.status === "ok" ? own(state.config.failures, rootId) : null);
  const next = nextHandoffFailure(base ?? null, { code, message, now });
  if (state.status === "ok" || state.status === "missing") {
    try { patchHandoffConfig(prwHome, (c) => { c.failures[rootId] = next; return c; }, { now }); } catch { /* keep in-memory mirror */ }
  }
  return next;
}

/** Persist the once-only migration marker + lastHandoff BEFORE waking the new session. */
export function markHandoffSuccess(prwHome, record, { now = Date.now() } = {}) {
  if (!isPlainObject(record) || !isSafeHandoffRootId(record.rootId)) throw exposedError("invalid handoff record", "handoff_record_invalid", 400);
  if (typeof record.newSessionId !== "string" || !record.newSessionId) throw exposedError("newSessionId required", "handoff_record_invalid", 400);
  if (typeof record.newTitle !== "string" || !record.newTitle) throw exposedError("newTitle required", "handoff_record_invalid", 400);
  for (const k of ["handoffFile", "handoffJson", "taskDir"]) {
    if (typeof record[k] !== "string" || !record[k]) throw exposedError(`${k} required`, "handoff_record_invalid", 400);
  }
  const at = typeof record.at === "string" && record.at ? record.at : new Date(now).toISOString();
  const entry = { newSessionId: record.newSessionId, title: record.newTitle, oldTitle: record.oldTitle ?? null, at, followupDelivered: false };
  for (const k of ["handoffFile", "handoffJson", "taskDir", "workspace"]) if (typeof record[k] === "string") entry[k] = record[k];
  const last = {
    rootId: record.rootId, oldSessionId: record.rootId, newSessionId: record.newSessionId, newTitle: record.newTitle,
    oldTitle: record.oldTitle ?? null, at, handoffFile: record.handoffFile, handoffJson: record.handoffJson, taskDir: record.taskDir,
  };
  return patchHandoffConfig(prwHome, (c) => {
    c.migratedRoots = { ...(c.migratedRoots || {}), [record.rootId]: entry };
    c.lastHandoff = last;
    delete c.failures[record.rootId];
    return c;
  }, { now });
}

export function markHandoffFollowupDelivered(prwHome, rootId, { now = Date.now() } = {}) {
  return patchHandoffConfig(prwHome, (c) => {
    const e = own(c.migratedRoots, rootId);
    if (!e) return c;
    c.migratedRoots[rootId] = { ...e, followupDelivered: true };
    return c;
  }, { now });
}

// ---------- threshold gate / status view ----------

export function computeEffectiveThreshold(thresholdTokens, contextWindow) {
  const t = typeof thresholdTokens === "number" && Number.isFinite(thresholdTokens) && thresholdTokens > 0 ? thresholdTokens : HANDOFF_DEFAULT_THRESHOLD_TOKENS;
  const w = typeof contextWindow === "number" && Number.isFinite(contextWindow) && contextWindow > 0 ? contextWindow : null;
  return { thresholdTokens: t, contextWindow: w, effectiveThreshold: w !== null && w < t ? w : t };
}

/**
 * eligible only when enabled && not migrated && pressureTokens >= min(thresholdTokens, contextWindow).
 * thresholdReached is computed regardless of enabled/migrated for status display.
 */
export function evaluateHandoffGate({ config, pressureTokens = null, contextWindow = null, rootId = null, now = Date.now(), failure = null } = {}) {
  const cfg = isPlainObject(config) && config.thresholdTokens !== undefined ? config : defaultHandoffConfig();
  const pt = typeof pressureTokens === "number" && Number.isFinite(pressureTokens) && pressureTokens >= 0 ? pressureTokens : null;
  const cw = typeof contextWindow === "number" && Number.isFinite(contextWindow) && contextWindow > 0 ? contextWindow : null;
  const { effectiveThreshold } = computeEffectiveThreshold(cfg.thresholdTokens, cw);
  const thresholdReached = pt !== null && pt >= effectiveThreshold;
  const migrated = Boolean(rootId && cfg.migratedRoots && own(cfg.migratedRoots, rootId));
  const base = {
    enabled: cfg.enabled === true, migrated, thresholdReached, pressureTokens: pt, contextWindow: cw, effectiveThreshold,
  };
  if (cfg.enabled !== true) return { ...base, eligible: false, reason: "disabled" };
  if (migrated) return { ...base, eligible: false, reason: "already_migrated" };
  if (pt === null) return { ...base, eligible: false, reason: "no_pressure_data" };
  if (!thresholdReached) return { ...base, eligible: false, reason: "below_threshold" };
  const f = failure ?? (rootId && cfg.failures ? own(cfg.failures, rootId) : null) ?? null;
  if (f) {
    const block = isFailureBlocking(f, now);
    if (block === "failure_halted") return { ...base, eligible: false, reason: "failure_halted", failure: { ...f } };
    if (block === "failure_cooldown") return { ...base, eligible: false, reason: "failure_cooldown", failure: { ...f }, nextRetryAt: f.at + failureCooldownMs(f.count) };
  }
  return { ...base, eligible: true, reason: "eligible", failure: f ? { ...f } : null };
}

/** Read-only view for GET /api/prw-progress/handoff and CLI status. Never writes or triggers. */
export function viewHandoffStatus({ prwHome = defaultPrwHome(), rootId = null, pressure = null, now = Date.now(), inFlight = false, failure = null } = {}) {
  const state = readHandoffState(prwHome);
  const cfg = state.config;
  const pt = pressure && typeof pressure.pressureTokens === "number" && Number.isFinite(pressure.pressureTokens) ? pressure.pressureTokens : null;
  const cw = pressure && typeof pressure.contextWindow === "number" && Number.isFinite(pressure.contextWindow) && pressure.contextWindow > 0 ? pressure.contextWindow : null;
  const { effectiveThreshold } = computeEffectiveThreshold(cfg.thresholdTokens, cw);
  const persistedFailure = rootId ? own(cfg.failures, rootId) : null;
  const effFailure = failure ?? persistedFailure ?? null;
  const gate = evaluateHandoffGate({ config: cfg, pressureTokens: pt, contextWindow: cw, rootId, now, failure: effFailure });
  const h = cfg.lastHandoff;
  return {
    ok: true, rootId: rootId ?? null, configStatus: state.status, configError: state.error ?? null,
    enabled: cfg.enabled, thresholdTokens: cfg.thresholdTokens, minTokens: HANDOFF_MIN_TOKENS, maxTokens: HANDOFF_MAX_TOKENS,
    effectiveThreshold, pressureTokens: pt, contextWindow: cw, thresholdReached: gate.thresholdReached,
    pressurePercent: pt !== null && effectiveThreshold > 0 ? Math.min(100, Math.round((pt / effectiveThreshold) * 100)) : null,
    reason: gate.reason, inFlight: inFlight === true,
    latestHandoff: h ? {
      oldSessionId: h.rootId, newSessionId: h.newSessionId, title: h.newTitle, oldTitle: h.oldTitle ?? null,
      at: h.at, handoffFile: h.handoffFile, handoffJson: h.handoffJson, taskDir: h.taskDir,
    } : null,
    migrated: rootId ? (own(cfg.migratedRoots, rootId) ?? null) : null,
    failure: rootId ? effFailure : null,
    config: { schemaVersion: HANDOFF_SCHEMA_VERSION, enabled: cfg.enabled, thresholdTokens: cfg.thresholdTokens, minTokens: HANDOFF_MIN_TOKENS, maxTokens: HANDOFF_MAX_TOKENS, updatedAt: cfg.updatedAt },
  };
}

// ---------- title normalization / naming ----------

const OSC_SEQUENCE = /(?:\u001B\]|\u009D)(?:(?!\u0007|\u001B\\)[\s\S])*(?:\u0007|\u001B\\|$)/gu;
const CSI_SEQUENCE = /(?:\u001B\[|\u009B)[0-?]*[ -/]*[@-~]/gu;
const ESC_SEQUENCE = /\u001B[@-_]/gu;
const CONTROL_CHARACTER = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/gu;
const DIRECTIONAL_CONTROL = /[\u200B\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\uFEFF]/gu;

/** One-line normalized title text (mirrors the sanitization DSH sessionTitle.rename applies). */
export function normalizeTitleText(input) {
  return String(input ?? "")
    .replace(OSC_SEQUENCE, "")
    .replace(CSI_SEQUENCE, "")
    .replace(ESC_SEQUENCE, "")
    .replace(CONTROL_CHARACTER, "")
    .replace(DIRECTIONAL_CONTROL, "")
    .replace(/\s+/gu, " ")
    .trim();
}

export function truncateTitleUtf8(input, maxBytes) {
  const s = String(input ?? "");
  const limit = Number.isInteger(maxBytes) && maxBytes >= 0 ? maxBytes : 0;
  if (Buffer.byteLength(s, "utf8") <= limit) return s;
  let used = 0; let out = "";
  for (const ch of s) {
    const b = Buffer.byteLength(ch, "utf8");
    if (used + b > limit) break;
    out += ch; used += b;
  }
  return out;
}

function utf8Len(s) { return Buffer.byteLength(String(s), "utf8"); }

/** Beijing calendar date YYYYMMDD for a Date/ms/string; null when input is invalid. */
export function beijingYmd(date) {
  const d = toDate(date);
  if (!d) return null;
  const p = shanghai(d);
  return `${p.y}${pad2(p.mo)}${pad2(p.d)}`;
}

function parseTrailingDate(text) {
  for (const re of [/(\d{4})-(\d{2})-(\d{2})$/, /(\d{4})(\d{2})(\d{2})$/]) {
    const m = re.exec(text);
    if (!m) continue;
    const y = Number(m[1]); const mo = Number(m[2]); const d = Number(m[3]);
    if (y < 1970 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31) continue;
    const dt = new Date(Date.UTC(y, mo - 1, d));
    if (dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d) return { len: m[0].length };
  }
  return null;
}

function resolveTodayYmd(today) {
  if (typeof today === "string") {
    const s = today.trim();
    if (/^\d{8}$/.test(s)) {
      const y = Number(s.slice(0, 4)); const mo = Number(s.slice(4, 6)); const d = Number(s.slice(6, 8));
      const dt = new Date(Date.UTC(y, mo - 1, d));
      if (dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d) return s;
      return null;
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
      const ymd = s.replace(/-/g, "");
      const y = Number(ymd.slice(0, 4)); const mo = Number(ymd.slice(4, 6)); const d = Number(ymd.slice(6, 8));
      const dt = new Date(Date.UTC(y, mo - 1, d));
      if (dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d) return ymd;
      return null;
    }
  }
  return beijingYmd(today);
}

/**
 * Pure naming rule:
 *  - oldTitle ends with YYYYMMDD / YYYY-MM-DD -> replace that date with today's Beijing YYYYMMDD
 *  - otherwise append "-<YYYYMMDD>"; empty title -> "PRW-<YYYYMMDD>"
 *  - on conflict (case-insensitive) try a..z appended after the date; all used -> handoff_title_exhausted
 *  - every candidate fits opts.maxTitleBytes (default 80, matching DSH maxTitleBytes) by truncating the prefix only.
 */
export function deriveMigratedTitle(oldTitle, today, existingTitles = [], opts = {}) {
  const maxTitleBytes = opts && Number.isInteger(opts.maxTitleBytes) && opts.maxTitleBytes > 0 ? opts.maxTitleBytes : HANDOFF_DEFAULT_MAX_TITLE_BYTES;
  const ymd = resolveTodayYmd(today);
  if (!ymd) return { ok: false, code: "handoff_today_invalid", error: "handoff_today_invalid", message: "today 不是有效日期" };
  const normalized = normalizeTitleText(oldTitle);
  let prefix; let sep; let mode;
  const trailing = normalized ? parseTrailingDate(normalized) : null;
  if (!normalized) { prefix = "PRW"; sep = "-"; mode = "fallback_empty"; }
  else if (trailing) { prefix = normalized.slice(0, normalized.length - trailing.len); sep = ""; mode = "replaced_date"; }
  else { prefix = normalized; sep = "-"; mode = "appended_date"; }
  const taken = new Set();
  const add = (arr) => {
    if (!Array.isArray(arr)) return;
    for (const t of arr) {
      if (typeof t !== "string") continue;
      const n = normalizeTitleText(t).toLowerCase();
      if (n) taken.add(n);
    }
  };
  add(existingTitles);
  if (opts && Array.isArray(opts.reservedTitles)) add(opts.reservedTitles);
  const fixedBytes = utf8Len(ymd) + utf8Len(sep);
  const build = (suffix) => {
    const budget = maxTitleBytes - fixedBytes - suffix.length;
    if (budget < 0) return null;
    let p = truncateTitleUtf8(prefix, budget);
    if (p.length < prefix.length) p = p.trimEnd();
    return p + sep + ymd + suffix;
  };
  const suffixes = [""];
  for (let i = 0; i < 26; i++) suffixes.push(String.fromCharCode(97 + i));
  let base = null;
  for (const suffix of suffixes) {
    const candidate = build(suffix);
    if (candidate === null) {
      return { ok: false, code: "handoff_title_budget_invalid", error: "handoff_title_budget_invalid", message: "标题字节预算不足以容纳日期与重名后缀", ymd, mode };
    }
    if (suffix === "") base = candidate;
    if (!taken.has(candidate.toLowerCase())) {
      return { ok: true, title: candidate, base, dateSuffix: ymd, suffix, mode };
    }
  }
  return {
    ok: false, code: "handoff_title_exhausted", error: "handoff_title_exhausted",
    message: `同工作区标题 ${base} 的 a–z 重名后缀已全部占用，无法命名新会话`, base, dateSuffix: ymd, mode,
  };
}

// ---------- secret scrubbing ----------

const TOKEN_CONST_SOURCE = "\\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+){1,}\\b";
// Conservative generic token shape (no hyphen/slash: those are normal filename/path characters):
// (a) 24+ chars made of [A-Za-z0-9+_=] containing lower AND upper AND digit AND one of _ + = (e.g. TOPSECRET_SENTINEL_7f3a9c,
//     base64 with +/=); plain lowercase snake_case identifiers/paths no longer match.
// (b) 32+ pure alphanumeric with mixed lower/upper/digit (API keys/hex-like blended secrets).
const MIXED_TOKEN_SOURCE = "\\b(?=[A-Za-z0-9+_=]{24,}\\b)(?=[A-Za-z0-9+_=]*[a-z])(?=[A-Za-z0-9+_=]*[A-Z])(?=[A-Za-z0-9+_=]*[0-9])(?=[A-Za-z0-9+_=]*[_+=])[A-Za-z0-9+_=]{24,}\\b|\\b(?=[A-Za-z0-9]{32,}\\b)(?=[A-Za-z0-9]*[a-z])(?=[A-Za-z0-9]*[A-Z])(?=[A-Za-z0-9]*[0-9])[A-Za-z0-9]{32,}\\b";
const JWT_SOURCE = "\\beyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{4,}\\b";

/** Scrub one free-text value: existing redactSecrets() + generic token-shaped secrets, single line. */
export function scrubHandoffText(value, maxLen = 300) {
  let s = String(value ?? "");
  s = redactSecrets(s);
  s = s.replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*/g, "[REDACTED_KEY_MATERIAL]");
  s = s.replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, "Bearer [REDACTED]");
  s = s.replace(new RegExp(JWT_SOURCE, "g"), "[REDACTED_JWT]");
  s = s.replace(/\b(?:token|api[_-]?key|access[_-]?token|refresh[_-]?token|secret|password|passwd|pwd|cookie|session[_-]?id|authorization)\s*[:=]\s*[^\s,;]+/gi, "[REDACTED_TOKEN]");
  s = s.replace(new RegExp(TOKEN_CONST_SOURCE, "g"), "[REDACTED_TOKEN]");
  s = s.replace(new RegExp(MIXED_TOKEN_SOURCE, "g"), "[REDACTED_TOKEN]");
  s = s.replace(/\b[0-9a-fA-F]{32,}\b/g, "[REDACTED_TOKEN]");
  s = s.replace(/\[\[(REDACTED(?:_[A-Z]+)?)\]\]/g, "[$1]");
  s = s.replace(/\[REDACTED_TOKEN\]=+/g, "[REDACTED_TOKEN]");
  s = s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g, "");
  s = s.replace(/\s+/g, " ").trim();
  const limit = Number.isInteger(maxLen) && maxLen > 0 ? maxLen : 300;
  if (s.length > limit) s = s.slice(0, limit) + "…";
  return s;
}

/** Return a reason code when HANDOFF output still looks like it contains a secret; null when clean. */
export function findUnsafeHandoffContent(text) {
  let s = String(text ?? "");
  s = s.replace(/\b[0-9a-f]{64}\b/g, ""); // code-generated sha256 values (lowercase hex)
  const raw = s;
  s = s.replace(/\\?\[REDACTED[A-Z_]*\\?\]/g, " REDACTED "); // our own placeholders (incl. [REDACTED] and markdown-escaped labels)
  if (/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(raw)) return "private_key";
  if (/\b(?:AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{16,}|github_pat_[A-Za-z0-9_]+|gh[pousr]_[A-Za-z0-9_]+|npm_[A-Za-z0-9]{6,})\b/.test(s)) return "known_token";
  if (/\bsk-[A-Za-z0-9_-]{10,}\b/.test(s)) return "api_key";
  if (/(?:Authorization\s*[:=]\s*Bearer\s+|Bearer\s+)(?!REDACTED\b)[A-Za-z0-9._~+/-]{8,}/i.test(s)) return "bearer";
  if (/(?:password|passwd|pwd|token|api[_-]?key)\s*[:=]\s*(?!REDACTED\b)[^\s,;]+/i.test(s)) return "secret_assignment";
  if (new RegExp(JWT_SOURCE).test(s)) return "jwt";
  // Normal file names / link targets / paths are not secrets: mask path-like tokens (Windows drive/UNC/backslash
  // paths, POSIX/relative paths, file names with extensions) before the generic token-shape checks.
  s = s.replace(/\]\(<[^>]*>\)/g, "](LINK)");
  s = s.replace(/\b[A-Za-z]:[\\/][^\s`"'<>|)*]+/g, " PATH ");
  s = s.replace(/\\\\[^\s`"'<>|]+/g, " PATH ");
  s = s.replace(/(^|[\s`"'(])(?:\.{1,2}[\\/]|\/)[^\s`"'<>)]+/g, "$1 PATH ");
  s = s.replace(/\b[A-Za-z0-9_.+\\/-]*\\[A-Za-z0-9_.+\\/-]*/g, " PATH ");
  s = s.replace(/\b[A-Za-z0-9_.+-]+(?:\/[A-Za-z0-9_.+-]+)+\b/g, " PATH ");
  s = s.replace(/\b[\w.+/-]+\.[A-Za-z0-9]{1,8}\b/g, " FILE ");
  if (new RegExp(TOKEN_CONST_SOURCE).test(s)) return "token_constant";
  if (new RegExp(MIXED_TOKEN_SOURCE).test(s)) return "token_mixed";
  if (/\b[0-9a-fA-F]{40,}\b/.test(s)) return "hex_token";
  return null;
}

/** Final fail-closed guard: refuse to write HANDOFF outputs that still contain secret-shaped content. */
export function assertHandoffOutputClean(markdown, manifest) {
  const jsonText = typeof manifest === "string" ? manifest : JSON.stringify(manifest ?? {});
  for (const [label, text] of [["HANDOFF.md", String(markdown ?? "")], ["HANDOFF.json", jsonText]]) {
    const bad = findUnsafeHandoffContent(text);
    if (bad) throw handoffError("handoff_output_secret_detected", `${label} 输出命中凭据/敏感 token 形态（${bad}），已中止生成`);
  }
  return true;
}

function textValue(v, maxLen = 300) {
  if (v === null || v === undefined) return "";
  let s;
  if (typeof v === "string") s = v;
  else if (typeof v === "number" || typeof v === "boolean") s = String(v);
  else { try { s = JSON.stringify(v); } catch { s = ""; } }
  return scrubHandoffText(s, maxLen);
}

/** Tolerant list-of-text conversion (never produces "[object Object]"; objects are JSON serialized then scrubbed). */
export function listOfText(value, maxLen = 240, maxItems = 8) {
  const out = [];
  const push = (x) => {
    if (out.length >= maxItems) return;
    if (x === null || x === undefined) return;
    let s;
    if (typeof x === "string") s = x;
    else if (typeof x === "object") { try { s = JSON.stringify(x); } catch { s = ""; } }
    else s = String(x);
    s = scrubHandoffText(String(s).replace(/^\s*[-*]\s+/, ""), maxLen);
    if (s) out.push(s);
  };
  if (Array.isArray(value)) { for (const x of value) push(x); }
  else if (typeof value === "string") { for (const line of value.split(/\r?\n/)) push(line); }
  else push(value);
  return out;
}

// ---------- file / evidence safety ----------

const SKIP_DIRS = new Set(["node_modules", ".git", "__pycache__", ".cache", ".venv", "venv", "tmp", "temp", "dist", "build", "handoff-archive"]);

function isSensitiveName(name) {
  const base = String(name || "").toLowerCase();
  if (!base) return true;
  if (/(token|cookie|secret|credential|api[_-]?key|\.env)/.test(base)) return true;
  if (/(^|[._\-\s])(env|npmrc|netrc|pem|key|keys|p12|pfx|asc|kdbx|password|passwd|id_rsa|id_ed25519)([._\-\s]|$)/.test(base)) return true;
  return false;
}
function looksLikeTokenName(name) { return new RegExp(TOKEN_CONST_SOURCE).test(String(name || "")); }
function looksLikeKnownSecretToken(text) {
  const t = String(text || "");
  if (!t) return false;
  if (/(?:^|[._\-\s])(?:sk-[A-Za-z0-9_-]{10,}|gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+|npm_[A-Za-z0-9]{6,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{16,})/.test(t)) return true;
  if (/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\./.test(t)) return true;
  if (new RegExp(TOKEN_CONST_SOURCE).test(t)) return true;
  if (new RegExp(MIXED_TOKEN_SOURCE).test(t)) return true;
  if (/\b[0-9a-fA-F]{32,}\b/.test(t)) return true;
  return false;
}
function isSecretLikeSegment(seg) {
  if (isSensitiveName(seg) || looksLikeTokenName(seg)) return true;
  const s = String(seg || "");
  const stem = s.replace(/\.[A-Za-z0-9]{1,8}$/, "");
  if (looksLikeKnownSecretToken(s)) return true;
  if (stem !== s && looksLikeKnownSecretToken(stem)) return true;
  return false;
}
function pathHasSensitiveSegment(rel) { return String(rel).split("/").some(isSecretLikeSegment); }

/**
 * Shared safety classification for a candidate file inside taskDir.
 * Rejects path escape, secret-like names, symlinks, non-files and oversized files BEFORE reading.
 */
export function classifyEvidenceFile(taskDir, candidate, { maxBytes = MAX_EVIDENCE_BYTES } = {}) {
  const root = path.resolve(String(taskDir));
  const abs = path.resolve(String(candidate));
  const rel = path.relative(root, abs);
  if (!rel) return { ok: false, reason: "not_file" };
  if (rel.startsWith("..") || path.isAbsolute(rel)) return { ok: false, reason: "outside" };
  const relPosix = rel.split(path.sep).join("/");
  if (pathHasSensitiveSegment(relPosix)) return { ok: false, reason: "sensitive" };
  let st;
  try { st = fs.lstatSync(abs); } catch { return { ok: false, reason: "missing" }; }
  if (st.isSymbolicLink()) return { ok: false, reason: "symlink" };
  if (!st.isFile()) return { ok: false, reason: "not_file" };
  if (st.size > maxBytes) return { ok: false, reason: "too_large" };
  let buf;
  try { buf = fs.readFileSync(abs); } catch { return { ok: false, reason: "unreadable" }; }
  return {
    ok: true, abs, relPath: relPosix, bytes: buf.length, mtimeMs: st.mtimeMs,
    mtime: new Date(st.mtimeMs).toISOString(), sha256: createHash("sha256").update(buf).digest("hex"),
  };
}

export function filePurpose(rel) {
  const base = path.posix.basename(rel);
  const known = {
    "task.md": "任务书：目标/范围/验收", "PLAN-FROZEN.md": "冻结方案（方向基准）", "TASK-SPLIT.md": "任务划分/并行形态",
    "decision-log.md": "决策与 intake/go 记录", "RESUME.md": "中断续跑说明", "RUNBOOK.md": "无人值守运行手册",
    "status.json": "任务状态（进度/阻塞/下一步）", "RESULT.md": "结果汇总", "FINAL-REPORT.md": "最终报告",
    "EVIDENCE-MANIFEST.json": "证据清单",
  };
  if (rel === "status.json") return known["status.json"];
  if (!rel.includes("/") && known[base]) return known[base];
  if (/^work\/gates\/PM[-_]?PLAN/.test(rel)) return "PM 实施计划（方案门送审稿）";
  if (/^work\/gates\/REVIEW[-_]?PLAN/.test(rel)) return "Review 方案门报告";
  if (/^work\/gates\/REVIEW[-_]?ARTIFACT/.test(rel)) return "Review 产物门报告";
  if (/^work\/gates\/WH[-_]/.test(rel)) return "WH 验证报告";
  if (/^work\/evidence\//.test(rel) || rel.startsWith("evidence/")) return "证据/验证原始文件";
  if (/\.log$/i.test(base)) return "日志";
  if (/\.(mjs|js|cjs|sh|ps1|py)$/i.test(base)) return "脚本/代码";
  if (/\.(json|jsonl)$/i.test(base)) return "结构化数据";
  if (/\.md$/i.test(base)) return "文档/报告";
  if (/\.(patch|diff)$/i.test(base)) return "补丁/差异";
  return "任务文件";
}

function filePriority(rel) {
  const base = path.posix.basename(rel);
  if (rel === "task.md" || rel === "PLAN-FROZEN.md" || rel === "status.json" || rel === "decision-log.md") return 0;
  if (rel === "TASK-SPLIT.md" || rel === "RESUME.md" || rel === "RUNBOOK.md" || rel === "RESULT.md" || rel === "FINAL-REPORT.md") return 1;
  if (/^work\/gates\/PM[-_]?PLAN/.test(rel)) return 2;
  if (/^work\/gates\/REVIEW[-_]?PLAN/.test(rel)) return 3;
  if (/^work\/gates\/REVIEW[-_]?ARTIFACT/.test(rel)) return 4;
  if (/^work\/gates\/WH[-_]/.test(rel)) return 4;
  if (base === "EVIDENCE-MANIFEST.json") return 5;
  if (rel.startsWith("work/evidence/") || rel.startsWith("evidence/")) return 6;
  if (/\.md$/i.test(rel) || rel.startsWith("work/gates/")) return 7;
  if (/\.(mjs|js|cjs|sh|ps1|py)$/i.test(rel)) return 8;
  return 9;
}

/** Priority-ordered, bounded file bus scan of taskDir (skips caches, symlinks, secret-like names, >25MB). */
export function scanTaskFiles(taskDir, { maxFiles = 120, maxHashBytes = MAX_EVIDENCE_BYTES } = {}) {
  const root = path.resolve(String(taskDir));
  const collected = [];
  const skipped = { sensitive: 0, large: 0, symlink: 0, other: 0 };
  let visited = 0;
  const walk = (dir, relDir, depth) => {
    if (depth > 6) return;
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const ent of ents) {
      if (visited++ > 2000) return;
      const abs = path.join(dir, ent.name);
      const rel = relDir ? relDir + "/" + ent.name : ent.name;
      if (ent.isDirectory()) {
        if (SKIP_DIRS.has(ent.name) || isSecretLikeSegment(ent.name)) continue;
        walk(abs, rel, depth + 1);
        continue;
      }
      if (ent.isSymbolicLink()) { skipped.symlink++; continue; }
      if (!ent.isFile()) { if (!ent.isDirectory()) skipped.other++; continue; }
      if (rel === "HANDOFF.md" || rel === "HANDOFF.json") continue;
      if (pathHasSensitiveSegment(rel)) { skipped.sensitive++; continue; }
      let st;
      try { st = fs.lstatSync(abs); } catch { skipped.other++; continue; }
      if (st.isSymbolicLink()) { skipped.symlink++; continue; }
      if (!st.isFile()) { skipped.other++; continue; }
      if (st.size > maxHashBytes) { skipped.large++; continue; }
      let buf;
      try { buf = fs.readFileSync(abs); } catch { skipped.other++; continue; }
      collected.push({
        path: abs, relPath: rel, purpose: filePurpose(rel),
        sha256: createHash("sha256").update(buf).digest("hex"), bytes: buf.length, mtime: new Date(st.mtimeMs).toISOString(),
        priority: filePriority(rel),
      });
    }
  };
  walk(root, "", 0);
  collected.sort((a, b) => a.priority - b.priority || a.relPath.localeCompare(b.relPath));
  const kept = collected.slice(0, maxFiles);
  return {
    files: kept.map(({ priority, ...rest }) => rest),
    omitted: Math.max(0, collected.length - kept.length),
    total: collected.length,
    skipped,
  };
}

/** Load task docs leniently. Never throws; missing files are reported as absent. */
export function loadTaskDocs(taskDir) {
  const root = path.resolve(String(taskDir));
  const statusRead = readJsonFileCompat(path.join(root, "status.json"));
  let status = null; let statusKind = "missing";
  if (statusRead.ok) {
    if (isPlainObject(statusRead.value)) { status = statusRead.value; statusKind = "ok"; } else statusKind = "invalid";
  } else if (!statusRead.missing) statusKind = "invalid";
  const readText = (name) => { try { return fs.readFileSync(path.join(root, name), "utf8").replace(/^\uFEFF/, ""); } catch { return ""; } };
  const decisionLog = readText("decision-log.md");
  const resume = readText("RESUME.md");
  let manifest = null; let manifestPath = null; let manifestRelPath = null; let manifestStatus = "missing";
  for (const rel of ["evidence/EVIDENCE-MANIFEST.json", "EVIDENCE-MANIFEST.json"]) {
    const p = path.join(root, rel);
    const r = readJsonFileCompat(p);
    if (r.ok) {
      manifestPath = p; manifestRelPath = rel;
      if (isPlainObject(r.value)) { manifest = r.value; manifestStatus = "ok"; } else { manifestStatus = "invalid"; }
      break;
    }
    if (!r.missing) { manifestPath = p; manifestRelPath = rel; manifestStatus = "invalid"; break; }
  }
  return { taskDir: root, status, statusKind, decisionLog, resume, manifest, manifestPath, manifestRelPath, manifestStatus };
}

/** Build evidence pool from manifest items + extra evidence/ files, all through classifyEvidenceFile. */
export function buildEvidencePool({ taskDir, manifest = null, manifestPath = null, manifestRelPath = null, manifestStatus = "missing" } = {}) {
  const root = path.resolve(String(taskDir));
  const evidence = [];
  const referenced = new Set();
  const manifestDir = manifestPath ? path.dirname(path.resolve(String(manifestPath))) : null;
  const rawItems = isPlainObject(manifest) ? (Array.isArray(manifest.items) ? manifest.items : (Array.isArray(manifest.entries) ? manifest.entries : [])) : [];
  for (const it of rawItems.slice(0, 100)) {
    if (!isPlainObject(it)) continue;
    const kindRaw = typeof it.kind === "string" && it.kind ? it.kind : (typeof it.url === "string" && it.url ? "url" : "file");
    const base = {
      id: scrubHandoffText(it.id ?? "", 80),
      kind: scrubHandoffText(kindRaw, 20),
      title: scrubHandoffText(it.title || it.label || it.id || "证据", 200) || "证据",
      label: scrubHandoffText(it.label ?? "", 200),
      summary: scrubHandoffText(it.summary ?? it.description ?? "", 240),
    };
    if (kindRaw === "url" || (typeof it.url === "string" && it.url)) {
      const rawUrl = String(it.url ?? it.path ?? "");
      const safeUrl = /^https?:\/\//i.test(rawUrl) ? scrubHandoffText(rawUrl, 500) : "";
      evidence.push({ ...base, external: true, url: safeUrl, exists: Boolean(safeUrl) });
      continue;
    }
    const rawPath = typeof it.path === "string" ? it.path : "";
    if (!rawPath) { evidence.push({ ...base, exists: false, skipReason: "missing" }); continue; }
    const candidates = [];
    if (manifestDir) candidates.push(path.resolve(manifestDir, rawPath));
    candidates.push(path.resolve(root, rawPath));
    let resolved = null; let sawSensitive = false; let sawOutside = false; let sawSymlink = false; let sawLarge = false; let sawMissing = false;
    const seen = new Set();
    for (const cand of candidates) {
      const key = cand.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      const cls = classifyEvidenceFile(root, cand);
      if (cls.ok) { resolved = cls; break; }
      if (cls.reason === "sensitive") sawSensitive = true;
      else if (cls.reason === "outside") sawOutside = true;
      else if (cls.reason === "symlink") sawSymlink = true;
      else if (cls.reason === "too_large") sawLarge = true;
      else if (cls.reason === "missing") sawMissing = true;
    }
    if (resolved) {
      referenced.add(resolved.relPath.toLowerCase());
      evidence.push({ ...base, exists: true, path: resolved.abs, relPath: resolved.relPath, sha256: resolved.sha256, bytes: resolved.bytes, mtime: resolved.mtime });
      continue;
    }
    const entry = { ...base, exists: false };
    if (sawSensitive) { entry.skipped = true; entry.skipReason = "sensitive"; }
    else if (sawSymlink) { entry.skipped = true; entry.skipReason = "symlink"; }
    else if (sawLarge) { entry.skipped = true; entry.skipReason = "too_large"; }
    else if (sawOutside && !sawMissing) { entry.skipped = true; entry.skipReason = "outside"; }
    else entry.skipReason = "missing";
    if (!entry.skipped) {
      const maybeAbs = path.resolve(root, rawPath);
      const maybeRel = path.relative(root, maybeAbs).split(path.sep).join("/");
      if (maybeRel && !maybeRel.startsWith("..") && !path.isAbsolute(maybeRel) && !pathHasSensitiveSegment(maybeRel)) entry.relPath = maybeRel;
    }
    evidence.push(entry);
  }
  const extras = [];
  const dir = path.join(root, "evidence");
  let dirStat = null;
  try { dirStat = fs.lstatSync(dir); } catch { dirStat = null; }
  const evidenceDirExists = Boolean(dirStat && dirStat.isDirectory() && !dirStat.isSymbolicLink());
  if (evidenceDirExists) {
    const walk = (d, depth) => {
      if (depth > 4 || extras.length >= 20) return;
      let ents;
      try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
      for (const ent of ents) {
        if (extras.length >= 20) break;
        const abs = path.join(d, ent.name);
        const rel = path.relative(root, abs).split(path.sep).join("/");
        if (ent.isDirectory()) {
          if (!SKIP_DIRS.has(ent.name) && !isSecretLikeSegment(ent.name)) walk(abs, depth + 1);
          continue;
        }
        if (!ent.isFile()) continue;
        if (rel.toLowerCase() === "evidence/evidence-manifest.json") continue;
        if (referenced.has(rel.toLowerCase())) continue;
        const cls = classifyEvidenceFile(root, abs);
        if (!cls.ok) continue;
        extras.push({ path: cls.abs, relPath: cls.relPath, purpose: "证据池文件", sha256: cls.sha256, bytes: cls.bytes, mtime: cls.mtime, source: "dir" });
      }
    };
    walk(dir, 0);
  }
  extras.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return { evidence, extras: extras.slice(0, 20), manifestRelPath: manifestRelPath ?? null, manifestStatus, evidenceDirExists };
}

// ---------- credentials (locations only) ----------

function safeExists(p) { try { return fs.existsSync(p); } catch { return false; } }

export function defaultCredentialLocations({ homeDir = os.homedir(), dshHome = defaultDshHome() } = {}) {
  const out = [];
  const npmrc = path.join(String(homeDir), ".npmrc");
  out.push({ name: "npm 登录凭据", purpose: "npm 登录/发布（token 所在）", location: npmrc, exists: safeExists(npmrc), valid: "未知（未读取）", twoFactor: "本人处理（如有）" });
  const cred = path.join(String(dshHome), ".credentials.yaml");
  out.push({ name: "DSH 凭据存储", purpose: "DSH 模型/服务凭据（DSH 管理）", location: cred, exists: safeExists(cred), valid: "未知（未读取）", twoFactor: "本人处理（如有）" });
  const tokenDir = path.join(String(homeDir), "Desktop", "token管理");
  if (safeExists(tokenDir)) out.push({ name: "桌面 token 管理目录", purpose: "本地 token 文件目录（只列位置，不读取内容）", location: tokenDir, exists: true, valid: "未知（未读取）", twoFactor: "本人处理（如有）" });
  // Platform-neutral feedback upload token file (Linux/fnOS): listed only when it exists; content is never read.
  const feedbackToken = path.join(String(dshHome), "prw", "feedback-token");
  if (safeExists(feedbackToken)) out.push({ name: "反馈上传令牌文件", purpose: "GitHub 反馈上传/查询令牌（只列位置，不读取内容）", location: feedbackToken, exists: true, valid: "未知（未读取）", twoFactor: "本人处理（如有）" });
  return out;
}

const CRED_FIELDS = ["name", "purpose", "location", "exists", "valid", "twoFactor", "owner", "note"];

/** Whitelist-only credential location sanitizer: secret-bearing fields are never copied. */
export function sanitizeCredentialLocations(hints) {
  const arr = Array.isArray(hints) ? hints : (hints && typeof hints === "object" ? [hints] : []);
  const out = [];
  for (const h of arr) {
    if (!isPlainObject(h)) continue;
    const e = {};
    for (const k of CRED_FIELDS) {
      if (!Object.prototype.hasOwnProperty.call(h, k)) continue;
      const v = h[k];
      if (k === "exists") { if (typeof v === "boolean") e.exists = v; continue; }
      if (v === null || v === undefined) continue;
      let s;
      if (typeof v === "string") s = v;
      else if (typeof v === "number" || typeof v === "boolean") s = String(v);
      else continue;
      s = scrubHandoffText(s, 200);
      if (s) e[k] = s;
    }
    if (!e.name && !e.location) continue;
    if (!e.name) e.name = "凭据";
    if (!e.valid) e.valid = "未知（未读取）";
    if (!e.twoFactor) e.twoFactor = "本人处理（如有）";
    out.push(e);
  }
  return out;
}

export function collectCredentialLocations({ credentialHints = [], status = null, homeDir = os.homedir(), dshHome = defaultDshHome() } = {}) {
  const hints = [];
  if (Array.isArray(credentialHints)) hints.push(...credentialHints);
  else if (credentialHints && typeof credentialHints === "object") hints.push(credentialHints);
  if (isPlainObject(status)) {
    if (Array.isArray(status.credentials)) hints.push(...status.credentials);
    if (Array.isArray(status.credentialLocations)) hints.push(...status.credentialLocations);
  }
  const all = [...defaultCredentialLocations({ homeDir, dshHome }), ...sanitizeCredentialLocations(hints)];
  const seen = new Set(); const out = [];
  for (const c of all) {
    const key = `${c.name || ""}|${c.location || ""}`.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key); out.push(c);
  }
  return out;
}

// ---------- runtime info ----------

export function collectRuntimeInfo({ prwHome = defaultPrwHome(), workspaceDir = null, rootId = null, route = null, status = null, now = Date.now(), config = null } = {}) {
  const cfg = config ?? getHandoffConfig(prwHome);
  const info = {
    model: route && route.provider && route.model ? { provider: scrubHandoffText(route.provider, 120), model: scrubHandoffText(route.model, 160) } : null,
    peak: { available: false },
    autoAdvance: { available: false, enabled: null },
    handoff: { enabled: cfg.enabled === true, thresholdTokens: cfg.thresholdTokens },
    watchdog: { bound: Boolean(status && typeof status.watchSessionId === "string" && status.watchSessionId) },
    subagents: [],
    otherTasks: { available: false },
    quota: "未知（插件不读取模型额度）",
    externalServices: "未记录（搬家不探测外部服务）",
  };
  try {
    const ps = readPeakState(prwHome);
    const ev = route && route.provider && route.model ? evaluatePeak(new Date(now), route.provider, route.model, ps.config) : { matched: false, isPeak: false };
    info.peak = {
      available: ps.status === "ok" || ps.status === "missing", configStatus: ps.status, auto: ps.config.auto === true,
      matched: ev.matched === true, isPeak: ev.isPeak === true, windowKey: ev.windowKey ? scrubHandoffText(ev.windowKey, 80) : null,
      nextTransitionAt: ev.nextTransitionAt ? new Date(ev.nextTransitionAt).toISOString() : null,
    };
  } catch { info.peak = { available: false }; }
  try { info.autoAdvance = { available: true, enabled: readAutoAdvanceState(autoAdvanceStatePath(prwHome)).enabled === true }; } catch { info.autoAdvance = { available: false, enabled: null }; }
  try {
    if (Array.isArray(status?.subagents) || (typeof status?.subagents === "string" && status.subagents.trim())) info.subagents = listOfText(status.subagents, 200, 8);
  } catch { /* ignore */ }
  try {
    if (workspaceDir) {
      const tasksRoot = path.join(String(workspaceDir), ".dsh", "tasks");
      const ents = fs.readdirSync(tasksRoot, { withFileTypes: true });
      let total = 0; let active = 0; let failed = 0; const failedIds = [];
      for (const ent of ents) {
        if (!ent.isDirectory()) continue;
        const r = readJsonFileCompat(path.join(tasksRoot, ent.name, "status.json"));
        if (!r.ok || !isPlainObject(r.value)) continue;
        total++;
        const st = r.value;
        const isFailed = st.failed === true || /^(failed|error|aborted)$/i.test(String(st.stage ?? ""));
        if (isFailed) { failed++; if (failedIds.length < 5) failedIds.push(scrubHandoffText(ent.name, 80)); } else active++;
      }
      info.otherTasks = { available: true, total, active, failed, failedIds };
    }
  } catch { /* ignore */ }
  return info;
}

function sanitizeRuntime(rt) {
  if (!isPlainObject(rt)) return {};
  const out = { ...rt };
  if (isPlainObject(rt.model)) out.model = { provider: scrubHandoffText(rt.model.provider ?? "", 120), model: scrubHandoffText(rt.model.model ?? "", 160) };
  else out.model = null;
  if (isPlainObject(rt.peak)) out.peak = { ...rt.peak, windowKey: rt.peak.windowKey ? scrubHandoffText(rt.peak.windowKey, 80) : null, nextTransitionAt: rt.peak.nextTransitionAt ? scrubHandoffText(rt.peak.nextTransitionAt, 60) : null };
  out.subagents = listOfText(rt.subagents, 200, 8);
  if (isPlainObject(rt.otherTasks)) out.otherTasks = { ...rt.otherTasks, failedIds: listOfText(rt.otherTasks.failedIds, 80, 8) };
  out.quota = scrubHandoffText(rt.quota ?? "未知（插件不读取模型额度）", 160);
  out.externalServices = scrubHandoffText(rt.externalServices ?? "未记录（搬家不探测外部服务）", 160);
  return out;
}

// ---------- HANDOFF document (pure rendering) ----------

function mdLink(label, target) {
  const safeLabel = String(label).replace(/[\[\]]/g, "\\$&");
  const t = String(target).replace(/>/g, "%3E");
  return `[${safeLabel}](<${t}>)`;
}
function cellText(v) { return scrubHandoffText(v ?? "", 200).replace(/\|/g, "\\|"); }

function extractResumeNext(resumeText) {
  const lines = String(resumeText ?? "").split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (!/^\s*#{1,6}\s*.*(下一步|next)/i.test(lines[i])) continue;
    for (let j = i + 1; j < lines.length; j++) {
      const line = lines[j].trim();
      if (!line) continue;
      if (/^#{1,6}\s/.test(line)) break;
      const cleaned = scrubHandoffText(line.replace(/^[-*+]\s+/, "").replace(/^\d+[.)]\s+/, ""), 300);
      if (cleaned) return cleaned;
    }
  }
  return null;
}

function collectPitfalls(status, decisionLog, resume) {
  const out = [];
  const seen = new Set();
  const push = (s) => { const v = scrubHandoffText(s, 220); if (v && !seen.has(v) && out.length < 6) { seen.add(v); out.push(v); } };
  for (const key of ["pitfalls", "knownIssues", "avoid"]) {
    if (status && status[key] !== undefined) for (const x of listOfText(status[key], 220, 4)) push(x);
  }
  const pitRe = /踩坑|坑|禁走|失败原因|下一个人不要|不要重复|试过无效|无效路径|BLOCKED/;
  for (const src of [String(decisionLog ?? ""), String(resume ?? "")]) {
    for (const raw of src.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || !pitRe.test(line)) continue;
      push(line.replace(/^#{1,6}\s*/, "").replace(/^[-*+]\s+/, "").replace(/^\d+[.)]\s+/, ""));
    }
  }
  return out;
}

const CORE_DOCS = [
  ["task.md", "任务书：目标/范围/验收"], ["PLAN-FROZEN.md", "冻结方案（方向基准）"], ["TASK-SPLIT.md", "任务划分/并行形态"],
  ["decision-log.md", "决策与 intake/go 记录"], ["RESUME.md", "中断续跑说明"], ["RUNBOOK.md", "无人值守运行手册"],
  ["status.json", "任务状态（进度/阻塞/下一步）"],
];

function skipReasonText(reason) {
  switch (reason) {
    case "sensitive": return "疑似凭据/敏感文件";
    case "symlink": return "符号链接";
    case "too_large": return "超过 25MB";
    case "outside": return "越出任务目录";
    case "not_file": return "非普通文件";
    default: return "未找到";
  }
}

/** Pure function: all data must already be loaded/sanitized. Returns {markdown, manifest}. */
export function buildHandoffDocument(input = {}) {
  const rootId = String(input.rootId ?? "");
  // Titles are free text from session history: scrub before they enter HANDOFF.md / HANDOFF.json (M4).
  const oldTitleRaw = typeof input.oldTitle === "string" && input.oldTitle ? input.oldTitle : null;
  const oldTitle = oldTitleRaw ? (scrubHandoffText(oldTitleRaw, 200) || null) : null;
  const newTitle = scrubHandoffText(String(input.newTitle ?? ""), 200);
  const workspaceDir = typeof input.workspaceDir === "string" ? input.workspaceDir : "";
  const taskDir = String(input.taskDir ?? "");
  const generatedAt = typeof input.generatedAt === "string" && input.generatedAt ? input.generatedAt : new Date().toISOString();
  const status = isPlainObject(input.status) ? input.status : null;
  const statusKind = input.statusKind || (status ? "ok" : "missing");
  const files = Array.isArray(input.files) ? input.files.map((f) => ({
    path: f.path, relPath: f.relPath, purpose: f.purpose, sha256: f.sha256, bytes: f.bytes, mtime: f.mtime,
  })) : [];
  const fileScan = isPlainObject(input.fileScan) ? input.fileScan : { omitted: 0, total: files.length, skipped: {} };
  const skipped = isPlainObject(fileScan.skipped) ? fileScan.skipped : {};
  const creds = Array.isArray(input.credentialsLocations) ? input.credentialsLocations : [];
  const evidence = Array.isArray(input.evidence) ? input.evidence : [];
  const extras = Array.isArray(input.evidenceExtras) ? input.evidenceExtras : [];
  const manifestRel = typeof input.manifestRelPath === "string" && input.manifestRelPath ? input.manifestRelPath : null;
  const runtime = sanitizeRuntime(input.runtime);
  const pressure = isPlainObject(input.pressure) ? input.pressure : null;

  const statusCurrent = textValue(status?.current, 300) || textValue(status?.stage, 120) || "未知";
  const stageText = textValue(status?.stage, 80) || "未记录";
  const percentText = typeof status?.percent === "number" && Number.isFinite(status.percent) ? `${status.percent}%` : "未记录";
  const failedFlag = status?.failed === true ? "（failed=true）" : "";
  const nextFromStatus = textValue(status?.next, 300) || null;
  const resumeNext = !nextFromStatus && typeof input.resume === "string" ? extractResumeNext(input.resume) : null;
  const nextAction = nextFromStatus || resumeNext || null;
  const nextActionDisplay = nextAction || "未记录（请读 status.json / RESUME.md 确认）";
  const blockers = listOfText(status?.blockers, 240, 8);
  const needsDecision = listOfText(status?.needsDecision, 240, 8);
  const recentDecisions = String(input.decisionLog ?? "").split(/\r?\n/).filter((l) => /^##\s+/.test(l)).slice(-3)
    .map((l) => scrubHandoffText(l.replace(/^##\s+/, ""), 200)).filter(Boolean);
  const pitfalls = collectPitfalls(status, input.decisionLog, input.resume);
  const unverified = listOfText(status?.unverified, 240, 8);
  const risks = listOfText(status?.risks, 240, 8);

  const present = new Set(files.map((f) => f.relPath));
  const taskDocs = CORE_DOCS.filter(([rel]) => present.has(rel)).map(([rel, purpose]) => ({ title: rel, relPath: rel, path: path.join(taskDir, rel), purpose }));
  const missingDocs = CORE_DOCS.filter(([rel]) => !present.has(rel)).map(([rel]) => rel);

  const md = [];
  md.push(`# HANDOFF — ${newTitle || rootId}`, "");
  md.push(`> 生成时间：${formatShanghai(generatedAt)}（Asia/Shanghai，ISO ${generatedAt}） · rootId：\`${rootId}\` · 旧会话：保留（${oldTitle ? `《${oldTitle}》` : "标题未记录"}）`);
  md.push("> 来源：PRW 插件确定性生成（不调用 LLM）；只引用已存在的产物，缺失项标“未找到/未记录”；凭据只写位置不写值。", "");
  md.push("## 0. 一句话现状与下一步唯一动作", "");
  md.push(`- 现状：${statusCurrent}`);
  md.push(`- 下一步唯一动作：${nextActionDisplay}`, "");

  md.push("## 1. 任务与授权", "");
  md.push("授权：用户已授权继续推进本项目；范围/边界以 task.md（及 PLAN-FROZEN.md，若存在）为准，intake/go 与决策记录见 decision-log.md。", "");
  if (taskDocs.length) for (const d of taskDocs) md.push(`- ${mdLink(d.title, d.relPath)} — ${d.purpose}`);
  else md.push("- 未找到任务文档（task.md / PLAN-FROZEN.md / status.json 等均不存在）。");
  if (missingDocs.length) md.push(`- 未找到：${missingDocs.join("、")}`);
  md.push("");

  md.push("## 2. 文件总线（按读取顺序）", "");
  if (!files.length) md.push("- 未找到任务文件。");
  else files.forEach((f, i) => md.push(`${i + 1}. ${mdLink(f.relPath, f.relPath)} — ${f.purpose} · ${f.bytes} B · ${formatShanghai(f.mtime)} · sha256 \`${f.sha256}\``));
  md.push("", `> 共列出 ${files.length} 个文件${fileScan.omitted > 0 ? `；超出上限省略 ${fileScan.omitted} 个` : ""}；跳过：疑似凭据/敏感 ${skipped.sensitive ?? 0}、超 25MB ${skipped.large ?? 0}、符号链接 ${skipped.symlink ?? 0}、其他 ${skipped.other ?? 0}。本次生成的 HANDOFF.md / HANDOFF.json 未列入总线（同目录；HANDOFF.json 见文末链接）。`, "");

  md.push("## 3. 证据池", "");
  if (manifestRel) {
    const stTxt = input.manifestStatus === "ok" ? `共 ${evidence.filter((e) => !e.skipped).length} 条` : (input.manifestStatus === "invalid" ? "解析失败，未采用" : "未找到");
    md.push(`- 证据清单：${mdLink(manifestRel, manifestRel)}（${stTxt}）`);
  } else md.push("- 证据清单：未找到（evidence/EVIDENCE-MANIFEST.json 与任务根 EVIDENCE-MANIFEST.json 均不存在）");
  for (const e of evidence) {
    const sum = e.summary ? ` — ${e.summary}` : "";
    if (e.external) md.push(`- ${e.url ? mdLink(e.title, e.url) : e.title}${sum}`);
    else if (e.exists && e.relPath) md.push(`- ${mdLink(e.title, e.relPath)}${sum}`);
    else if (e.skipped) md.push(`- ${e.title}（已跳过：${skipReasonText(e.skipReason)}${e.summary ? `；${e.summary}` : ""}）`);
    else md.push(`- ${e.title}（未找到${e.relPath ? `：${e.relPath}` : ""}${e.summary ? `；${e.summary}` : ""}）`);
  }
  if (input.evidenceDirExists) md.push(`- 证据目录：${mdLink("evidence/", "evidence/")}`);
  else md.push("- 证据目录：未找到 evidence/ 目录");
  if (extras.length) {
    md.push("- 额外证据文件（未被清单引用）：");
    for (const x of extras) md.push(`  - ${mdLink(x.relPath, x.relPath)} — ${x.purpose} · ${x.bytes} B · ${formatShanghai(x.mtime)} · sha256 \`${x.sha256}\``);
  }
  md.push("");

  md.push("## 4. 当前进度、下一步唯一动作与未完成清单", "");
  md.push(`- 阶段/进度：${stageText} / ${percentText}${failedFlag}`);
  md.push(`- 当前：${textValue(status?.current, 300) || "未记录"}`);
  md.push(`- 下一步唯一动作：${nextActionDisplay}`);
  md.push(`- 阻塞 blockers：${blockers.length ? blockers.join("；") : "无/未记录"}`);
  md.push(`- 待决定 needsDecision：${needsDecision.length ? needsDecision.join("；") : "无/未记录"}`);
  md.push(`- 最近决策：${recentDecisions.length ? recentDecisions.join("；") : "未记录"}`);
  if (statusKind !== "ok") md.push(`- status.json：${statusKind === "invalid" ? "解析失败/结构无效（未采用）" : "未找到"}`);
  md.push("");

  md.push("## 5. 已踩坑 / 禁走路径 / 已知失败原因", "");
  if (pitfalls.length) for (const p of pitfalls) md.push(`- ${p}`); else md.push("- 未记录");
  md.push("");

  md.push("## 6. 凭据与登录方式（只写位置/用途，绝不写值）", "");
  if (creds.length) {
    md.push("| 名称 | 用途 | 存放位置 | 是否存在 | 是否有效 | 2FA/本人 |", "|---|---|---|---|---|---|");
    for (const c of creds) md.push(`| ${cellText(c.name)} | ${cellText(c.purpose ?? "")} | ${cellText(c.location ?? "")} | ${c.exists === true ? "是" : (c.exists === false ? "否" : "未知")} | ${cellText(c.valid ?? "未知（未读取）")} | ${cellText(c.twoFactor ?? "本人处理（如有）")} |`);
  } else md.push("- 凭据位置：未记录。");
  md.push("", "> 本文件只记录位置与用途，不读取、不包含任何密码、token、cookie、密钥或恢复码值；登录、2FA/验证码由本人完成。", "");

  md.push("## 7. 子代理 / 看门狗 / 外部服务 / 模型额度状态", "");
  md.push(`- 当前模型：${runtime.model ? `${runtime.model.provider} / ${runtime.model.model}` : "未知"}`);
  if (runtime.peak && runtime.peak.available) {
    md.push(`- 峰谷（Command Code 规则）：${runtime.peak.matched ? (runtime.peak.isPeak ? "峰值（自动巡检/自动拉起暂停）" : "谷值") : "无匹配规则/未知"}${runtime.peak.windowKey ? `；窗口 ${runtime.peak.windowKey}` : ""}${runtime.peak.nextTransitionAt ? `；下一次切换 ${runtime.peak.nextTransitionAt}` : ""}；auto=${runtime.peak.auto === true ? "on" : "off"}`);
  } else md.push("- 峰谷：未知");
  md.push(`- 自动推进开关：${runtime.autoAdvance && runtime.autoAdvance.available ? (runtime.autoAdvance.enabled ? "开启" : "关闭") : "未知"}`);
  const pInfo = pressure && typeof pressure.pressureTokens === "number" && Number.isFinite(pressure.pressureTokens)
    ? `；本次触发记录压力 pressureTokens=${pressure.pressureTokens}${typeof pressure.contextWindow === "number" && Number.isFinite(pressure.contextWindow) ? ` / contextWindow=${pressure.contextWindow}` : ""}` : "";
  md.push(`- 搬家配置：enabled=${runtime.handoff?.enabled === true ? "true" : "false"}；thresholdTokens=${runtime.handoff?.thresholdTokens ?? "未记录"}${pInfo}`);
  md.push(`- 看门狗：${runtime.watchdog?.bound ? "任务已绑定本会话（watchSessionId 已设置）" : "未绑定本会话或任务状态未记录"}`);
  md.push(`- 子代理：${Array.isArray(runtime.subagents) && runtime.subagents.length ? runtime.subagents.join("；") : "未知（任务状态未记录）"}`);
  if (runtime.otherTasks && runtime.otherTasks.available) {
    md.push(`- 其他任务（同工作区）：共 ${runtime.otherTasks.total} 个，进行中 ${runtime.otherTasks.active} 个，失败 ${runtime.otherTasks.failed} 个${runtime.otherTasks.failed && runtime.otherTasks.failedIds && runtime.otherTasks.failedIds.length ? `（${runtime.otherTasks.failedIds.join("、")}）` : ""}`);
  } else md.push("- 其他任务：未知");
  md.push(`- 模型额度：${runtime.quota || "未知（插件不读取额度）"}`);
  md.push(`- 外部服务：${runtime.externalServices || "未记录（搬家不探测外部服务）"}`, "");

  md.push("## 8. 未验证项与风险", "");
  md.push("- 未验证项：" + (unverified.length ? "" : "未记录"));
  for (const u of unverified) md.push(`  - ${u}`);
  md.push("- 风险：" + (risks.length ? "" : "未记录"));
  for (const r of risks) md.push(`  - ${r}`);
  md.push("", "---", "", `机器可读清单：${mdLink("HANDOFF.json", "HANDOFF.json")} · 工作区：\`${workspaceDir || "未记录"}\` · 任务目录：\`${taskDir}\` · migratedFrom：\`${rootId}\`${oldTitle ? `（《${oldTitle}》）` : ""}`);

  const markdown = md.join("\n") + "\n";
  const manifest = {
    schemaVersion: 1, kind: "prw-context-handoff", generatedAt, rootId, oldTitle, newTitle,
    workspaceDir, taskDir, boundTask: input.boundTask === true,
    sections: {
      summary: { current: statusCurrent, nextAction },
      task: taskDocs.map((d) => ({ title: d.title, relPath: d.relPath, path: d.path, purpose: d.purpose })),
      missingTaskDocs: missingDocs,
      fileBus: {
        count: files.length, omitted: fileScan.omitted ?? 0, total: fileScan.total ?? files.length,
        skipped: { sensitive: skipped.sensitive ?? 0, large: skipped.large ?? 0, symlink: skipped.symlink ?? 0, other: skipped.other ?? 0 },
      },
      evidencePool: { manifestRelPath: manifestRel, manifestStatus: input.manifestStatus ?? "missing", evidenceDirExists: input.evidenceDirExists === true, entries: evidence, extras },
      progress: {
        stage: textValue(status?.stage, 80) || null, percent: typeof status?.percent === "number" && Number.isFinite(status.percent) ? status.percent : null,
        current: textValue(status?.current, 300) || null, next: nextFromStatus || null, blockers, needsDecision,
        failed: status?.failed === true, recentDecisions,
      },
      pitfalls,
      credentials: creds,
      runtime,
      risks: { unverified, risks },
    },
    files, evidence, nextAction, credentialsLocations: creds,
    migratedFrom: { sessionId: rootId, title: oldTitle },
  };
  return { markdown, manifest };
}

/** Write HANDOFF.md / HANDOFF.json atomically; archive existing files first (never overwrite unbacked). */
export function writeHandoffArtifacts(taskDir, doc, { now = new Date() } = {}) {
  const root = path.resolve(String(taskDir));
  const mdPath = path.join(root, "HANDOFF.md");
  const jsonPath = path.join(root, "HANDOFF.json");
  const backups = [];
  if (!doc || typeof doc.markdown !== "string" || !isPlainObject(doc.manifest)) throw handoffError("handoff_write_failed", "invalid handoff document", 500);
  try {
    fs.mkdirSync(root, { recursive: true });
    const stamp = shanghaiStamp(toDate(now) ?? new Date());
    for (const [src, ext] of [[mdPath, ".md"], [jsonPath, ".json"]]) {
      if (!fs.existsSync(src)) continue;
      const archiveDir = path.join(root, "handoff-archive");
      fs.mkdirSync(archiveDir, { recursive: true });
      let target = path.join(archiveDir, `HANDOFF-${stamp}${ext}`);
      let n = 2;
      while (fs.existsSync(target)) { target = path.join(archiveDir, `HANDOFF-${stamp}-${n}${ext}`); n++; }
      fs.copyFileSync(src, target);
      const s1 = fs.statSync(src); const s2 = fs.statSync(target);
      if (s1.size !== s2.size) throw new Error("backup size mismatch");
      backups.push(target);
    }
  } catch (e) {
    if (e && e.expose) throw e;
    throw handoffError("handoff_backup_failed", `HANDOFF 归档备份失败（未覆盖旧文件）：${String(e?.message ?? e).slice(0, 160)}`, 500);
  }
  const suffix = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const tmpJson = `${jsonPath}.tmp-${suffix}`;
  const tmpMd = `${mdPath}.tmp-${suffix}`;
  try {
    fs.writeFileSync(tmpJson, JSON.stringify(doc.manifest, null, 2) + "\n", "utf8");
    fs.writeFileSync(tmpMd, doc.markdown, "utf8");
    fs.renameSync(tmpJson, jsonPath);
    fs.renameSync(tmpMd, mdPath);
  } catch (e) {
    try { fs.rmSync(tmpJson, { force: true }); } catch { /* ignore */ }
    try { fs.rmSync(tmpMd, { force: true }); } catch { /* ignore */ }
    throw handoffError("handoff_write_failed", `写入 HANDOFF 失败：${String(e?.message ?? e).slice(0, 160)}`, 500);
  }
  return { handoffFile: mdPath, handoffJson: jsonPath, backups };
}

/**
 * Deterministic generator: loads docs/evidence/files, renders HANDOFF.md + HANDOFF.json, scrubs secrets,
 * runs the final output guard, then (write !== false) backs up existing files and writes atomically.
 */
export function generateHandoff(input = {}) {
  const taskDir = path.resolve(String(input.taskDir || ""));
  if (!taskDir) throw handoffError("handoff_task_dir_missing", "taskDir required", 400);
  const now = toDate(input.now) ?? new Date();
  const generatedAt = now.toISOString();
  const write = input.write !== false;
  const rootId = String(input.rootId ?? "");
  const newTitle = String(input.newTitle ?? "");
  const oldTitle = typeof input.oldTitle === "string" && input.oldTitle ? input.oldTitle : null;
  const workspaceDir = typeof input.workspaceDir === "string" ? input.workspaceDir : "";
  const docs = loadTaskDocs(taskDir);
  const fileScan = scanTaskFiles(taskDir, { maxFiles: Number.isInteger(input.maxFiles) && input.maxFiles > 0 ? input.maxFiles : 120 });
  const pool = buildEvidencePool({ taskDir, manifest: docs.manifest, manifestPath: docs.manifestPath, manifestRelPath: docs.manifestRelPath, manifestStatus: docs.manifestStatus });
  const hints = typeof input.credentialHints === "function" ? input.credentialHints({ rootId, taskDir, workspaceDir }) : input.credentialHints;
  const credentialsLocations = collectCredentialLocations({
    credentialHints: hints ?? [], status: docs.status,
    homeDir: input.homeDir ?? os.homedir(), dshHome: input.dshHome ?? defaultDshHome(),
  });
  const runtime = input.runtime ?? collectRuntimeInfo({ prwHome: input.prwHome, workspaceDir, rootId, route: input.route ?? null, status: docs.status, now: now.getTime() });
  const doc = buildHandoffDocument({
    rootId, oldTitle, newTitle, workspaceDir, taskDir, generatedAt, boundTask: input.boundTask === true,
    status: docs.status, statusKind: docs.statusKind, decisionLog: docs.decisionLog, resume: docs.resume,
    manifestRelPath: docs.manifestRelPath, manifestStatus: docs.manifestStatus,
    evidence: pool.evidence, evidenceExtras: pool.extras, evidenceDirExists: pool.evidenceDirExists,
    files: fileScan.files, fileScan: { omitted: fileScan.omitted, total: fileScan.total, skipped: fileScan.skipped },
    runtime, route: input.route ?? null, pressure: input.pressure ?? null, credentialsLocations,
  });
  assertHandoffOutputClean(doc.markdown, doc.manifest);
  const handoffFile = path.join(taskDir, "HANDOFF.md");
  const handoffJson = path.join(taskDir, "HANDOFF.json");
  const written = write ? writeHandoffArtifacts(taskDir, doc, { now }) : { handoffFile, handoffJson, backups: [] };
  return {
    ok: true, wrote: write, taskDir, handoffFile: written.handoffFile, handoffJson: written.handoffJson, generatedAt,
    markdown: doc.markdown, manifest: doc.manifest, files: fileScan.files, evidence: pool.evidence, extras: pool.extras,
    backups: written.backups, nextAction: doc.manifest.nextAction, credentialsLocations,
  };
}

// ---------- workspace title collection ----------

export function fallbackHandoffDirName(rootId) {
  const safe = String(rootId ?? "").replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+/, "_").slice(0, 80);
  return `handoff-${safe || "unknown"}`;
}

/** Collect titles of sessions in the same workspace (live sessions + projcache + migratedRoots). Never throws. */
export function collectWorkspaceTitles({ ctx = null, workspace, prwHome = null, projcacheDir = null, migratedRoots = null, dshHome = null } = {}) {
  const titles = [];
  const add = (t) => { if (typeof t === "string") { const n = normalizeTitleText(t); if (n) titles.push(n); } };
  const wsKey = workspace ? path.resolve(String(workspace)).toLowerCase() : null;
  const sameWs = (p) => typeof p === "string" && p && wsKey && path.resolve(p).toLowerCase() === wsKey;
  try {
    const sessionsSvc = ctx && typeof ctx.get === "function" ? ctx.get("sessions") : null;
    const titleSvc = ctx && typeof ctx.get === "function" ? ctx.get("sessionTitle") : null;
    const wd = ctx && typeof ctx.get === "function" ? ctx.get("workingDirectory") : null;
    const list = sessionsSvc && typeof sessionsSvc.list === "function" ? sessionsSvc.list() : [];
    for (const s of Array.isArray(list) ? list : []) {
      let sws = null;
      try { sws = wd && typeof wd.get === "function" ? wd.get(s) : (s && s.header ? s.header.cwd : null); } catch { sws = s && s.header ? s.header.cwd ?? null : null; }
      if (!sameWs(sws)) continue;
      let t = null;
      try { const snap = titleSvc && typeof titleSvc.get === "function" ? titleSvc.get(s) : null; t = snap && typeof snap.title === "string" ? snap.title : null; } catch { t = null; }
      if (!t) { try { t = s && (s.title ?? (s.header ? s.header.title : null)); } catch { t = null; } }
      add(t);
    }
  } catch { /* ignore */ }
  try {
    const baseHome = dshHome || (prwHome ? path.dirname(path.resolve(String(prwHome))) : defaultDshHome());
    const dir = projcacheDir || path.join(baseHome, "storages", "session_projcache", "sessions");
    let files = [];
    try { files = fs.readdirSync(dir); } catch { files = []; }
    for (const f of files) {
      if (!f.endsWith(".json")) continue;
      const r = readJsonFileCompat(path.join(dir, f));
      if (!r.ok || !isPlainObject(r.value)) continue;
      const rec = isPlainObject(r.value.record) ? r.value.record : r.value;
      const ident = isPlainObject(rec.identity) ? rec.identity : {};
      const rows = isPlainObject(rec.rows) ? rec.rows : {};
      const wdVal = rows.workingDirectory && typeof rows.workingDirectory === "object" ? rows.workingDirectory.val : (typeof rows.workingDirectory === "string" ? rows.workingDirectory : null);
      if (!sameWs(ident.cwd) && !sameWs(wdVal)) continue;
      let t = null;
      if (rows.title && typeof rows.title === "object" && typeof rows.title.val === "string") t = rows.title.val;
      else if (typeof rows.title === "string") t = rows.title;
      else if (isPlainObject(r.value.titleSnapshot) && isPlainObject(r.value.titleSnapshot.val) && typeof r.value.titleSnapshot.val.title === "string") t = r.value.titleSnapshot.val.title;
      add(t);
    }
  } catch { /* ignore */ }
  try {
    if (isPlainObject(migratedRoots)) {
      for (const v of Object.values(migratedRoots)) {
        if (!isPlainObject(v)) continue;
        if (!v.workspace || sameWs(v.workspace)) add(v.title);
      }
    }
  } catch { /* ignore */ }
  return [...new Set(titles)];
}

// ---------- prompts / notices ----------

export function buildNewSessionPrompt({ rootId, oldTitle, newTitle, handoffFile, handoffJson, nextAction }) {
  const oldLabel = oldTitle || rootId;
  const na = nextAction ? String(nextAction).slice(0, 120) : "见 HANDOFF.md 第 0 节";
  return [
    `[PRW 上下文搬家 · 续接] 本会话由旧会话《${oldLabel}》（${rootId}）按已确认的自动搬家规则迁移而来；旧会话保留，不要回旧会话继续。`,
    "这不是新需求：原任务已获用户授权、intake/go 已成立，不要重新询问用户是否全新项目，也不要重走圆桌。",
    `新会话名：《${newTitle}》。`,
    `请先完整阅读搬家文档：${handoffFile}（机器可读清单：${handoffJson}）。`,
    `然后只执行其中第 0 节的“下一步唯一动作”：${na}。`,
    "约束与验收以文档链接的 task.md / PLAN-FROZEN.md 及第 1–8 节为准；凭据只用第 6 节的位置与本人处理方式，不要内嵌或复制任何凭据值；缺失/未验证项见第 8 节。",
    "按已授权规则继续推进并按阶段留痕；旧会话只作历史保留。",
  ].join("\n");
}

export function buildOldSuccessNotice({ rootId, oldTitle, newTitle, newSessionId, pressure, handoffFile, handoffJson }) {
  const p = pressure && typeof pressure.pressureTokens === "number" ? pressure.pressureTokens : "未知";
  return [
    `[PRW 上下文搬家完成] 上下文压力 pressureTokens=${p} 已达搬家阈值；旧会话已保留。`,
    `新会话已创建并自动开始续接：《${newTitle}》（sessionId: ${newSessionId}）。`,
    `搬家文档：${handoffFile}`,
    `机器可读清单：${handoffJson}`,
    "本插件不会自动切换当前聊天界面；请告知用户打开上述新标题的新会话继续。不要在本旧会话继续执行任务。",
  ].join("\n");
}

export function buildOldFailureNotice({ rootId, code, message, failure, handoffFile, handoffJson }) {
  const lines = [`[PRW 上下文搬家未完成] 自动搬家失败（${code}）：${String(message || "").slice(0, 240)}`];
  lines.push("旧会话已保留、未切换到新会话。");
  if (failure) {
    if (failure.halted === true) lines.push(`已连续失败 ${failure.count} 次，自动重试已停手；请用户在设置中调整上下文搬家开关/阈值后重试，或稍后手动重试。`);
    else lines.push(`下次自动重试不早于：${new Date(failure.at + failureCooldownMs(failure.count)).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })}（第 ${failure.count} 次失败，冷却中）。`);
  }
  if (handoffFile) lines.push(`已生成的搬家文档（未创建新会话）：${handoffFile}${handoffJson ? `（${handoffJson}）` : ""}`);
  lines.push("请告知用户失败原因；本旧会话继续保留原任务上下文。");
  return lines.join("\n");
}

export function buildOldPartialFailureNotice({ rootId, newTitle, newSessionId, handoffFile, handoffJson, message }) {
  return [
    "[PRW 上下文搬家部分失败] 新会话已创建并已持久化迁移状态，但向新会话发送自动启动消息失败：" + String(message || "").slice(0, 200),
    `新会话：《${newTitle}》（sessionId: ${newSessionId}）；旧会话已保留，旧会话不要继续执行任务。`,
    `搬家文档：${handoffFile}`,
    `机器可读清单：${handoffJson}`,
    "本插件不会自动切换当前聊天界面；请告知用户手动打开该新会话并阅读搬家文档继续。该会话已标记为已迁移，不会重复搬家。",
  ].join("\n");
}

function appendHandoffLog(dir, info) {
  try {
    if (!dir) return;
    const taskDir = String(dir);
    if (!fs.existsSync(path.join(taskDir, "status.json"))) return;
    const entry = {
      ts: nowPlus8(new Date(info.at || Date.now())), actor: "PRW", type: "handoff",
      message: info.ok
        ? `上下文搬家：旧会话 ${info.rootId} → 新会话 ${info.newSessionId}（${info.newTitle}）`
        : `上下文搬家未完成：${info.code}（旧会话 ${info.rootId} ${info.committed ? "已创建新会话" : "保留"}）`,
      ...(info.handoff?.handoffJson ? { evidence: path.relative(taskDir, info.handoff.handoffJson).split(path.sep).join("/") } : {}),
      data: {
        kind: "handoff", ok: info.ok === true, committed: info.committed === true, rootId: info.rootId,
        newSessionId: info.newSessionId ?? null, newTitle: info.newTitle ?? null, oldTitle: info.oldTitle ?? null,
        code: info.code ?? null, followupDelivered: info.followupDelivered === true, disposedNewSession: info.disposedNewSession === true,
        handoffFile: info.handoff?.handoffFile ?? null, handoffJson: info.handoff?.handoffJson ?? null,
      },
    };
    fs.appendFileSync(path.join(taskDir, "PROJECT-LOG.jsonl"), JSON.stringify(entry) + "\n", "utf8");
  } catch { /* log is best-effort */ }
}

// ---------- controller ----------

export function createContextHandoffController(ctx, options = {}) {
  const prwHome = options.prwHome ? String(options.prwHome) : defaultPrwHome();
  const nowFn = typeof options.now === "function" ? options.now : () => Date.now();
  const isAllowed = typeof options.isAllowed === "function" ? options.isAllowed : () => true;
  const log = typeof options.log === "function" ? options.log : () => {};
  const dshHome = options.dshHome ? String(options.dshHome) : path.dirname(path.resolve(prwHome));
  const homeDir = options.homeDir ? String(options.homeDir) : os.homedir();
  const projcacheDir = options.projcacheDir ? String(options.projcacheDir) : path.join(dshHome, "storages", "session_projcache", "sessions");
  const maxTitleBytes = Number.isInteger(options.maxTitleBytes) && options.maxTitleBytes > 0 ? options.maxTitleBytes : HANDOFF_DEFAULT_MAX_TITLE_BYTES;
  const service = (name) => { try { return ctx && typeof ctx.get === "function" ? (ctx.get(name) ?? null) : null; } catch { return null; } };
  const inFlight = new Set();
  const reservedTitles = new Set();
  const memoryFailures = new Map();
  const warnAt = new Map();
  let disposed = false;
  const nowMs = () => { try { const t = nowFn(); return typeof t === "number" && Number.isFinite(t) ? t : Date.now(); } catch { return Date.now(); } };
  const safeLog = (msg) => { try { log(String(msg)); } catch { /* ignore */ } };

  function rootIdOf(agent) {
    try { const h = agent && agent.session && agent.session.header; return h && typeof h.id === "string" && h.id ? h.id : null; } catch { return null; }
  }
  function isRootEligible(agent) {
    try {
      if (!agent || typeof agent !== "object") return false;
      const rootId = rootIdOf(agent);
      if (!rootId) return false;
      if (agent.id !== undefined && agent.id !== rootId) return false;
      if (!isPrwRootSessionAgent(agent)) return false;
      if (!isPrwAutoResumeAgent(agent, ctx)) return false;
      return true;
    } catch { return false; }
  }
  function failureOf(state, rootId) {
    if (!rootId) return null;
    const persisted = state && state.status === "ok" ? own(state.config.failures, rootId) : null;
    const mem = memoryFailures.get(rootId) ?? null;
    if (persisted && mem) return (mem.at ?? 0) >= (persisted.at ?? 0) ? mem : persisted;
    return persisted || mem || null;
  }
  function readPressure(agent) {
    try {
      const tm = service("tokenMeter");
      if (!tm || typeof tm.contextPressure !== "function") return { pressureTokens: null, contextWindow: null };
      const p = tm.contextPressure(agent.session) || {};
      return {
        pressureTokens: typeof p.pressureTokens === "number" && Number.isFinite(p.pressureTokens) && p.pressureTokens >= 0 ? p.pressureTokens : null,
        contextWindow: typeof p.contextWindow === "number" && Number.isFinite(p.contextWindow) && p.contextWindow > 0 ? p.contextWindow : null,
      };
    } catch { return { pressureTokens: null, contextWindow: null }; }
  }

  async function maybeAuto(agent, boundary) {
    try {
      if (disposed) return { ok: false, skipped: "disposed" };
      if (!isAllowed()) return { ok: false, skipped: "not_allowed" };
      if (!isRootEligible(agent)) return { ok: false, skipped: "not_prw_root" };
      const rootId = rootIdOf(agent);
      if (inFlight.has(rootId)) return { ok: false, skipped: "in_flight" };
      const state = readHandoffState(prwHome);
      if (state.status === "corrupt" || state.status === "unreadable") {
        const t = nowMs(); const last = warnAt.get(rootId) ?? 0;
        if (t - last > 60000) { warnAt.set(rootId, t); safeLog(`[prw-handoff] context-handoff.json ${state.status}，已回退默认并跳过自动搬家（不写盘）: ${state.error ?? ""}`); }
        return { ok: false, skipped: "config_corrupt", code: "context_handoff_corrupt" };
      }
      const cfg = state.config;
      const failure = failureOf(state, rootId);
      const pressure = readPressure(agent);
      const gate = evaluateHandoffGate({ config: cfg, pressureTokens: pressure.pressureTokens, contextWindow: pressure.contextWindow, rootId, now: nowMs(), failure });
      if (!gate.eligible) return { ok: false, skipped: gate.reason, gate };
      return await migrateRoot(agent, { manual: false, pressure, boundary, gate });
    } catch (e) {
      safeLog(`[prw-handoff] auto check failed: ${String(e?.message ?? e).slice(0, 200)}`);
      return { ok: false, skipped: "error", code: e && e.code ? e.code : "handoff_failed" };
    }
  }

  async function migrateRoot(agent, { manual = false, pressure = null, boundary = "manual", gate = null } = {}) {
    const t0 = nowMs();
    if (disposed) return { ok: false, skipped: "disposed" };
    if (!isRootEligible(agent)) return { ok: false, skipped: "not_prw_root", code: "handoff_not_prw_root", statusCode: 409 };
    const rootId = rootIdOf(agent);
    if (inFlight.has(rootId)) return { ok: false, skipped: "in_flight", code: "handoff_in_flight", statusCode: 409 };
    if (manual && agent.status !== "idle") {
      const msg = "旧会话正在运行中，暂不能手动搬家；请在回合结束/空闲后重试";
      return { ok: false, skipped: "agent_busy", code: "handoff_agent_busy", statusCode: 409, error: msg, message: msg };
    }
    const stateRes = readHandoffState(prwHome);
    if (stateRes.status === "corrupt" || stateRes.status === "unreadable") {
      const msg = CORRUPT_WRITE_MESSAGE;
      return { ok: false, skipped: "config_corrupt", code: "context_handoff_corrupt", statusCode: 409, error: manual ? msg : msg, message: manual ? msg : "context_handoff_corrupt" };
    }
    const cfg = stateRes.config;
    if (own(cfg.migratedRoots, rootId)) {
      return { ok: false, skipped: "already_migrated", code: "handoff_already_migrated", statusCode: 409, error: "该会话已搬家过（一次耗尽只搬一次）", message: "该会话已搬家过（一次耗尽只搬一次）" };
    }
    const priorFailure = failureOf(stateRes, rootId);
    if (!manual) {
      if (!cfg.enabled) return { ok: false, skipped: "disabled", code: "handoff_disabled" };
      if (priorFailure) { const block = isFailureBlocking(priorFailure, t0); if (block) return { ok: false, skipped: block, code: block, failure: { ...priorFailure } }; }
      if (!gate) {
        const g = evaluateHandoffGate({ config: cfg, pressureTokens: pressure?.pressureTokens ?? null, contextWindow: pressure?.contextWindow ?? null, rootId, now: t0, failure: priorFailure });
        if (!g.eligible) return { ok: false, skipped: g.reason, gate: g };
      }
    }
    inFlight.add(rootId);
    let handle = null; let newAgent = null; let newSessionId = null; let newTitle = null; let oldTitle = ""; let reserved = null; let handoff = null;
    let workspace = null; let bound = null; let committed = false; let persisted = false;
    try {
      const agentsSvc = service("agents");
      if (!agentsSvc || typeof agentsSvc.create !== "function") throw handoffError("handoff_agents_unavailable", "agents 服务不可用，无法创建新会话");
      const titleSvc = service("sessionTitle");
      if (!titleSvc || typeof titleSvc.get !== "function" || typeof titleSvc.rename !== "function") throw handoffError("handoff_title_service_unavailable", "sessionTitle 服务不可用");
      const presets = service("agentPresets");
      if (!presets || typeof presets.resolve !== "function" || typeof presets.mount !== "function") throw handoffError("handoff_preset_unavailable", "agentPresets 服务不可用，无法装配 prw-lead");
      const wd = service("workingDirectory");
      let ws = null;
      try { ws = wd && typeof wd.get === "function" ? wd.get(agent.session) : null; } catch { ws = null; }
      if (typeof ws !== "string" || !ws || !path.isAbsolute(ws)) throw handoffError("handoff_workspace_unknown", "无法确定旧会话工作区");
      workspace = ws;
      let resolved = null;
      try { resolved = await presets.resolve(HANDOFF_PRESET_ID); } catch (e) { throw handoffError("handoff_preset_unavailable", `prw-lead preset 不可用：${String(e?.message ?? e).slice(0, 160)}`); }
      if (!resolved || resolved.id !== HANDOFF_PRESET_ID || resolved.broken) throw handoffError("handoff_preset_unavailable", `prw-lead preset 不可用${resolved && resolved.broken ? `：${String(resolved.broken).slice(0, 160)}` : ""}`);
      let route = null;
      try { if (typeof options.routeOf === "function") route = options.routeOf(agent); } catch { route = null; }
      if (!route || !route.provider || !route.model) {
        try { const cur = agent.model && typeof agent.model.current === "function" ? agent.model.current() : null; if (cur && cur.provider && cur.model) route = { provider: cur.provider, model: cur.model }; } catch { /* ignore */ }
      }
      if (!route || typeof route.provider !== "string" || !route.provider || typeof route.model !== "string" || !route.model) throw handoffError("handoff_route_unknown", "无法读取旧会话当前模型/提供商，不猜测");
      try { const snap = titleSvc.get(agent.session); oldTitle = snap && typeof snap.title === "string" ? snap.title : ""; } catch { oldTitle = ""; }
      let existingTitles = [];
      try { existingTitles = collectWorkspaceTitles({ ctx, workspace, prwHome, projcacheDir, migratedRoots: cfg.migratedRoots }); } catch { existingTitles = []; }
      const titleRes = deriveMigratedTitle(oldTitle, new Date(t0), [...existingTitles, ...reservedTitles], { maxTitleBytes });
      if (!titleRes.ok) throw handoffError(titleRes.code, titleRes.message || "标题用尽/不可用");
      newTitle = titleRes.title; reservedTitles.add(newTitle); reserved = newTitle;
      try { const list = readBoundTasks(workspace, rootId); bound = list.sort((a, b) => taskLastActivityMs(b.dir) - taskLastActivityMs(a.dir))[0] || null; } catch { bound = null; }
      const taskDir = bound ? bound.dir : path.join(workspace, ".dsh", "tasks", fallbackHandoffDirName(rootId));
      const pressureForDoc = pressure ?? readPressure(agent);
      let credentialHints = options.credentialHints;
      if (typeof credentialHints === "function") { try { credentialHints = credentialHints({ rootId, workspace, taskDir }); } catch { credentialHints = []; } }
      let runtime = null;
      try { runtime = collectRuntimeInfo({ prwHome, workspaceDir: workspace, rootId, route, status: bound?.status ?? null, now: t0, config: cfg }); } catch { runtime = null; }
      handoff = generateHandoff({
        taskDir, workspaceDir: workspace, rootId, oldTitle: oldTitle || null, newTitle, now: new Date(t0),
        route, pressure: pressureForDoc, runtime, prwHome, credentialHints: credentialHints ?? [], homeDir, dshHome, boundTask: Boolean(bound), write: true,
      });
      handle = await agentsSvc.create({
        meta: { cwd: workspace, agentPreset: resolved.id },
        agentOptions: { provider: route.provider, model: route.model },
        setup: async (agentCtx) => { await presets.mount(agentCtx, resolved.id); },
      });
      if (!handle || !handle.agent) throw handoffError("handoff_create_failed", "agents.create 未返回 agent");
      newAgent = handle.agent;
      newSessionId = (newAgent.session && newAgent.session.header && newAgent.session.header.id) || newAgent.id || null;
      if (typeof newSessionId !== "string" || !newSessionId) throw handoffError("handoff_create_failed", "新会话缺少 id");
      if (typeof agentsSvc.get === "function" && agentsSvc.get(newSessionId) !== newAgent) throw handoffError("handoff_create_failed", "新会话未成为 live agent");
      let snap = null;
      try { snap = titleSvc.rename(newAgent.session, newTitle); } catch (e) { throw handoffError("handoff_rename_failed", `新会话命名失败：${String(e?.message ?? e).slice(0, 160)}`); }
      let actual = snap && typeof snap.title === "string" ? snap.title : null;
      if (actual === null) { try { actual = titleSvc.get(newAgent.session)?.title ?? null; } catch { actual = null; } }
      if (actual !== newTitle) throw handoffError("handoff_rename_failed", `新会话实际标题与期望不一致（实际 ${JSON.stringify(actual)}）`);
      // M1 order: rename -> persist migrated state -> new session followup -> old session followup
      const atIso = new Date(t0).toISOString();
      const record = {
        rootId, newSessionId, newTitle, oldTitle: oldTitle || null, at: atIso, oldSessionId: rootId, title: newTitle,
        handoffFile: handoff.handoffFile, handoffJson: handoff.handoffJson, taskDir: handoff.taskDir, workspace,
      };
      try { markHandoffSuccess(prwHome, record, { now: t0 }); persisted = true; committed = true; } catch (e) { throw handoffError((e && e.code) || "handoff_state_persist_failed", `迁移状态持久化失败：${String(e?.message ?? e).slice(0, 160)}`); }
      memoryFailures.delete(rootId);
      let newSessionStarted = false; let followupError = null;
      try {
        newAgent.followup({ id: randomUUID(), role: "user", source: { kind: HANDOFF_SOURCE_KIND }, content: [{ type: "text", text: buildNewSessionPrompt({ rootId, oldTitle, newTitle, handoffFile: handoff.handoffFile, handoffJson: handoff.handoffJson, nextAction: handoff.nextAction }) }] });
        newSessionStarted = true;
      } catch (e) { followupError = e; }
      if (!newSessionStarted) {
        const code = "handoff_followup_failed";
        const message = String(followupError?.message ?? followupError ?? "followup failed").slice(0, 300);
        const failure = recordHandoffFailure(prwHome, rootId, { code, message, now: nowMs(), prev: priorFailure });
        if (failure) memoryFailures.set(rootId, failure);
        let oldNotified = false;
        try { agent.followup({ id: randomUUID(), role: "user", source: { kind: HANDOFF_SOURCE_KIND }, content: [{ type: "text", text: buildOldPartialFailureNotice({ rootId, newTitle, newSessionId, handoffFile: handoff.handoffFile, handoffJson: handoff.handoffJson, message }) }] }); oldNotified = true; } catch { /* ignore */ }
        appendHandoffLog(bound ? bound.dir : null, { ok: false, committed: true, rootId, newSessionId, newTitle, oldTitle: oldTitle || null, at: atIso, handoff, code, followupDelivered: false });
        return { ok: false, rootId, code, error: message, message, committed: true, newSessionId, newTitle, oldTitle: oldTitle || null, taskDir: handoff.taskDir, handoffFile: handoff.handoffFile, handoffJson: handoff.handoffJson, newSessionStarted: false, disposedNewSession: false, oldNotified, failure };
      }
      try { markHandoffFollowupDelivered(prwHome, rootId, { now: nowMs() }); } catch (e) { safeLog(`[prw-handoff] 记录 followupDelivered 失败（不影响迁移）: ${String(e?.message ?? e).slice(0, 160)}`); }
      let oldNotified = false;
      try {
        agent.followup({ id: randomUUID(), role: "user", source: { kind: HANDOFF_SOURCE_KIND }, content: [{ type: "text", text: buildOldSuccessNotice({ rootId, oldTitle, newTitle, newSessionId, pressure: pressureForDoc, handoffFile: handoff.handoffFile, handoffJson: handoff.handoffJson }) }] });
        oldNotified = true;
      } catch (e) { safeLog(`[prw-handoff] 旧会话提示发送失败（迁移已成功）: ${String(e?.message ?? e).slice(0, 160)}`); }
      appendHandoffLog(bound ? bound.dir : null, { ok: true, committed: true, rootId, newSessionId, newTitle, oldTitle: oldTitle || null, at: atIso, handoff, followupDelivered: true });
      return { ok: true, rootId, newSessionId, newTitle, oldTitle: oldTitle || null, taskDir: handoff.taskDir, handoffFile: handoff.handoffFile, handoffJson: handoff.handoffJson, newSessionStarted: true, oldSessionNotified: oldNotified, boundary, pressure: pressureForDoc, manual, committed: true };
    } catch (e) {
      if (committed || persisted) {
        safeLog(`[prw-handoff] 迁移已提交后出现异常（不回滚）: ${String(e?.message ?? e).slice(0, 200)}`);
        return { ok: false, rootId, code: "handoff_post_commit_error", error: String(e?.message ?? e).slice(0, 300), message: String(e?.message ?? e).slice(0, 300), committed: true, newSessionId, newTitle: newTitle ?? null, oldTitle: oldTitle || null, handoffFile: handoff?.handoffFile ?? null, handoffJson: handoff?.handoffJson ?? null };
      }
      let disposedNewSession = false;
      if (handle && typeof handle.dispose === "function") {
        try { await handle.dispose(); disposedNewSession = true; } catch (de) { safeLog(`[prw-handoff] dispose 新会话失败: ${String(de?.message ?? de).slice(0, 160)}`); }
      }
      if (reserved) reservedTitles.delete(reserved);
      const code = e && typeof e.code === "string" && e.code ? e.code : "handoff_failed";
      const message = String(e?.message ?? e).slice(0, 300);
      let failure = null;
      try { failure = recordHandoffFailure(prwHome, rootId, { code, message, now: nowMs(), prev: priorFailure ?? failureOf(readHandoffState(prwHome), rootId) }); } catch { failure = null; }
      if (!failure) failure = nextHandoffFailure(priorFailure ?? null, { code, message, now: nowMs() });
      memoryFailures.set(rootId, failure);
      let oldNotified = false;
      try {
        agent.followup({ id: randomUUID(), role: "user", source: { kind: HANDOFF_SOURCE_KIND }, content: [{ type: "text", text: buildOldFailureNotice({ rootId, code, message, failure, handoffFile: handoff?.handoffFile ?? null, handoffJson: handoff?.handoffJson ?? null }) }] });
        oldNotified = true;
      } catch (ne) { safeLog(`[prw-handoff] 旧会话失败提示发送失败: ${String(ne?.message ?? ne).slice(0, 160)}`); }
      let logDir = null;
      try { if (bound && bound.dir) logDir = bound.dir; else if (workspace) logDir = path.join(workspace, ".dsh", "tasks", fallbackHandoffDirName(rootId)); } catch { logDir = null; }
      appendHandoffLog(logDir, { ok: false, committed: false, rootId, newSessionId, newTitle, oldTitle: oldTitle || null, at: new Date(t0).toISOString(), handoff, code, disposedNewSession, followupDelivered: false });
      return { ok: false, rootId, code, error: message, message, committed: false, failure, disposedNewSession, oldNotified, handoffFile: handoff?.handoffFile ?? null, handoffJson: handoff?.handoffJson ?? null, taskDir: handoff?.taskDir ?? null, boundary, statusCode: e?.statusCode };
    } finally {
      inFlight.delete(rootId);
      if (!committed && reserved) reservedTitles.delete(reserved);
    }
  }

  async function migrateNow(agent) { return migrateRoot(agent, { manual: true, boundary: "manual" }); }

  async function handleTurnStopping(payload) {
    try { return await maybeAuto(payload?.agent, "turn-stopping"); }
    catch (e) { safeLog(`[prw-handoff] turn-stopping handler error: ${String(e?.message ?? e).slice(0, 200)}`); return { ok: false, skipped: "error" }; }
  }
  function handleStatus(payload) {
    try {
      if (!payload || payload.status !== "idle") return Promise.resolve();
      return Promise.resolve(maybeAuto(payload.agent, "idle")).catch((e) => {
        safeLog(`[prw-handoff] idle handler error: ${String(e?.message ?? e).slice(0, 200)}`);
      });
    } catch (e) { safeLog(`[prw-handoff] status handler error: ${String(e?.message ?? e).slice(0, 200)}`); return Promise.resolve(); }
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    inFlight.clear(); reservedTitles.clear(); memoryFailures.clear(); warnAt.clear();
  }
  return {
    prwHome, maybeAuto, migrateRoot, migrateNow, handleTurnStopping, handleStatus,
    isRootEligible, isInFlight: (rootId) => inFlight.has(rootId),
    clearFailure(rootId) { try { memoryFailures.delete(rootId); } catch { /* ignore */ } },
    failureFor(rootId) { try { return failureOf(readHandoffState(prwHome), rootId); } catch { return memoryFailures.get(rootId) ?? null; } },
    pressureFor(agent) { return readPressure(agent); },
    dispose,
  };
}

/** Install the two safe-boundary listeners (agent/turn-stopping + agent/status idle). No other listeners. */
export function installContextHandoff(ctx, options = {}) {
  const controller = createContextHandoffController(ctx, options);
  let offStopping = null; let offStatus = null;
  try { offStopping = ctx.on("agent/turn-stopping", (payload) => controller.handleTurnStopping(payload)); } catch { offStopping = null; }
  try { offStatus = ctx.on("agent/status", (payload) => controller.handleStatus(payload)); } catch { offStatus = null; }
  let disposed = false;
  const dispose = () => {
    if (disposed) return; disposed = true;
    for (const off of [offStopping, offStatus]) { try { if (typeof off === "function") off(); } catch { /* ignore */ } }
    try { controller.dispose(); } catch { /* ignore */ }
  };
  try { if (typeof ctx.effect === "function") ctx.effect(() => () => dispose()); } catch { /* ignore */ }
  return { ...controller, dispose };
}

// ---------- HTTP API handlers ----------

export function createHandoffHandlers({ hostCtx, prwHome = defaultPrwHome(), controller = null, now = () => Date.now() } = {}) {
  const nowMs = () => { try { const t = typeof now === "function" ? now() : now; return typeof t === "number" && Number.isFinite(t) ? t : Date.now(); } catch { return Date.now(); } };
  const scope = (sessionId) => {
    if (typeof sessionId !== "string" || !sessionId) throw withStatus("invalid or unknown session", 403, "handoff_scope_unavailable");
    let dir = null;
    try {
      const sessions = hostCtx.get?.("sessions");
      const s = sessions?.get?.(sessionId);
      const wd = hostCtx.get?.("workingDirectory");
      dir = s ? (typeof wd?.get === "function" ? wd.get(s) : null) : null;
    } catch { dir = null; }
    if (typeof dir !== "string" || !dir) throw withStatus("invalid or unknown session", 403, "handoff_scope_unavailable");
    const live = resolveLiveRoot(hostCtx, sessionId);
    if (!live.ok) throw withStatus("live PRW root session not found", 403, "handoff_scope_unavailable");
    return { ws: dir, live };
  };
  const requireRoot = (sessionId) => {
    const { ws, live } = scope(sessionId);
    if (live.isChild || live.rootId !== sessionId) throw withStatus("only the live PRW root session can change context handoff settings", 403, "handoff_scope_unavailable");
    return { ws, live };
  };
  const readPressure = (root) => {
    try {
      const tm = hostCtx.get?.("tokenMeter");
      if (!tm || typeof tm.contextPressure !== "function") return null;
      const p = tm.contextPressure(root.session) || {};
      return {
        pressureTokens: typeof p.pressureTokens === "number" && Number.isFinite(p.pressureTokens) ? p.pressureTokens : null,
        contextWindow: typeof p.contextWindow === "number" && Number.isFinite(p.contextWindow) && p.contextWindow > 0 ? p.contextWindow : null,
      };
    } catch { return null; }
  };
  const viewFor = (live) => {
    const pressure = readPressure(live.root);
    let extraFailure = null;
    try { extraFailure = controller && typeof controller.failureFor === "function" ? controller.failureFor(live.rootId) : null; } catch { extraFailure = null; }
    let inflight = false;
    try { inflight = Boolean(controller && typeof controller.isInFlight === "function" && controller.isInFlight(live.rootId)); } catch { inflight = false; }
    const v = viewHandoffStatus({ prwHome, rootId: live.rootId, pressure, now: nowMs(), inFlight: inflight, failure: extraFailure });
    return { ...v, rootId: live.rootId, writable: live.isChild !== true };
  };
  async function getView(sessionId) {
    const { live } = scope(sessionId);
    return viewFor(live);
  }
  async function post(body = {}) {
    if (!isPlainObject(body)) body = {};
    const sessionId = typeof body.sessionId === "string" ? body.sessionId : "";
    const { live } = requireRoot(sessionId);
    const action = typeof body.action === "string" ? body.action : "";
    if (action === "set-settings") {
      if (body.enabled === undefined && body.thresholdTokens === undefined) throw exposedError("enabled or thresholdTokens is required", "context_handoff_settings_empty", 400);
      if (body.enabled !== undefined && typeof body.enabled !== "boolean") throw exposedError("enabled must be boolean", "context_handoff_enabled_invalid", 400);
      if (body.thresholdTokens !== undefined && !validateThresholdTokens(body.thresholdTokens)) throw exposedError("thresholdTokens must be an integer between 64000 and 2000000", "context_handoff_threshold_invalid", 400);
      setHandoffSettings(prwHome, { enabled: body.enabled, thresholdTokens: body.thresholdTokens }, { now: nowMs(), rootId: live.rootId });
      try { controller?.clearFailure?.(live.rootId); } catch { /* ignore */ }
      return { ...viewFor(live), ok: true };
    }
    if (action === "migrate-now") {
      if (!controller || typeof controller.migrateNow !== "function") throw exposedError("migration controller unavailable", "handoff_unavailable", 500);
      const res = await controller.migrateNow(live.root);
      if (res && res.ok) return { ...viewFor(live), ok: true, result: res };
      const code = (res && res.code) || "handoff_failed";
      const message = (res && (res.error || res.message)) || code;
      const e = new Error(message);
      e.expose = true; e.code = code; e.statusCode = (res && res.statusCode) || 409;
      throw e;
    }
    throw exposedError("action must be set-settings or migrate-now", "context_handoff_action_invalid", 400);
  }
  return { getView, post };
}
