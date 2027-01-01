// Peak/valley (峰谷) hour rules for PRW auto-advance / timeout auto-resume gating.
// Pure evaluation helpers + atomic config persistence in $DSH_HOME/prw/peak-hours.json.
// No network, no credentials, no timers here (timers live in the callers).
import path from "node:path";
import { defaultPrwHome, atomicWriteJson } from "./prw-consent.mjs";
import { readJsonFileCompat } from "./prw-json-compat.mjs";

export const PEAK_HOURS_FILE = "peak-hours.json";
export const PEAK_CHOICES = Object.freeze(["continue_once", "continue_window", "pause"]);
export const DEFAULT_RULES = Object.freeze([
  {
    provider: "command-code",
    modelPrefix: "deepseek/",
    timezone: "Asia/Shanghai",
    peak: [
      { days: [1, 2, 3, 4, 5], start: "09:00", end: "12:00" },
      { days: [1, 2, 3, 4, 5], start: "14:00", end: "18:00" },
    ],
  },
]);

const ROOT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/;
const RESERVED_KEYS = new Set(["constructor", "prototype", "toString", "valueOf", "hasOwnProperty", "__proto__"]);

function exposedError(message, code, statusCode) {
  const e = new Error(message);
  e.expose = true;
  if (code) e.code = code;
  if (statusCode) e.statusCode = statusCode;
  return e;
}

function isPlainObject(v) { return v !== null && typeof v === "object" && !Array.isArray(v); }
function own(obj, key) { return Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined; }
export function isSafePeakRootId(id) { return typeof id === "string" && ROOT_ID_RE.test(id) && !RESERVED_KEYS.has(id); }

// ---------- HH:MM + timezone helpers ----------

/** Parse strict HH:MM (00:00..23:59) into minutes since local midnight. Throws an exposed error on invalid input. */
export function parseHhMm(text, name = "time") {
  if (typeof text !== "string" || !/^\d{2}:\d{2}$/.test(text)) throw exposedError(`${name} must be HH:MM`, "peak_hhmm_invalid");
  const hh = Number(text.slice(0, 2)); const mm = Number(text.slice(3, 5));
  if (!Number.isInteger(hh) || !Number.isInteger(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) throw exposedError(`${name} out of range (00:00-23:59)`, "peak_hhmm_invalid");
  return hh * 60 + mm;
}
function tryHhMm(text) { try { return parseHhMm(text); } catch { return null; } }

const formatterCache = new Map();
function getFormatter(tz) {
  let f = formatterCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
    });
    formatterCache.set(tz, f);
  }
  return f;
}
export function isValidTimezone(tz) {
  if (typeof tz !== "string" || !tz.trim()) return false;
  try { getFormatter(tz); return true; } catch { return false; }
}

function pad2(n) { return String(n).padStart(2, "0"); }

/** Wall-clock parts of `date` in IANA timezone `tz`; weekday is ISO 1=Mon..7=Sun. */
function localParts(date, tz) {
  const parts = getFormatter(tz).formatToParts(date);
  const o = {};
  for (const p of parts) if (p.type !== "literal") o[p.type] = p.value;
  let hour = Number(o.hour); if (hour === 24) hour = 0;
  const year = Number(o.year); const month = Number(o.month); const day = Number(o.day);
  const minutes = hour * 60 + Number(o.minute);
  const dow = new Date(Date.UTC(year, month - 1, day)).getUTCDay(); // 0=Sun..6=Sat
  const isoDay = dow === 0 ? 7 : dow;
  const dateStr = `${year}-${pad2(month)}-${pad2(day)}`;
  const prev = new Date(Date.UTC(year, month - 1, day) - 86400000);
  const prevIsoDow = prev.getUTCDay(); const prevIsoDay = prevIsoDow === 0 ? 7 : prevIsoDow;
  const prevDateStr = `${prev.getUTCFullYear()}-${pad2(prev.getUTCMonth() + 1)}-${pad2(prev.getUTCDate())}`;
  return { year, month, day, minutes, isoDay, dateStr, prevIsoDay, prevDateStr };
}

function toDate(d) {
  if (d instanceof Date) return Number.isNaN(d.getTime()) ? null : d;
  if (typeof d === "number" && Number.isFinite(d)) return new Date(d);
  if (typeof d === "string" && d.trim()) { const x = new Date(d); return Number.isNaN(x.getTime()) ? null : x; }
  return null;
}

// ---------- config model ----------

export function defaultPeakConfig() {
  return { schemaVersion: 1, auto: false, rules: structuredClone(DEFAULT_RULES), overrides: {}, asked: {}, updatedAt: null };
}

function normalizeDays(days) {
  if (!Array.isArray(days) || !days.length) return null;
  const out = [];
  for (const d of days) {
    if (!Number.isInteger(d) || d < 0 || d > 7) return null;
    const iso = d === 0 ? 7 : d;
    if (!out.includes(iso)) out.push(iso);
  }
  out.sort((a, b) => a - b);
  return out;
}

function normalizeRule(rule) {
  if (!isPlainObject(rule)) return null;
  if (typeof rule.provider !== "string" || !rule.provider.trim()) return null;
  const modelPrefix = typeof rule.modelPrefix === "string" ? rule.modelPrefix : (rule.modelPrefix === undefined ? "" : null);
  if (modelPrefix === null) return null;
  const timezone = typeof rule.timezone === "string" && rule.timezone.trim() ? rule.timezone : "Asia/Shanghai";
  if (!isValidTimezone(timezone)) return null;
  if (!Array.isArray(rule.peak) || !rule.peak.length) return null;
  const peak = [];
  for (const w of rule.peak) {
    if (!isPlainObject(w)) return null;
    const days = normalizeDays(w.days); if (!days) return null;
    const s = tryHhMm(w.start); const e = tryHhMm(w.end);
    if (s === null || e === null || s === e) return null;
    peak.push({ days, start: `${pad2(Math.floor(s / 60))}:${pad2(s % 60)}`, end: `${pad2(Math.floor(e / 60))}:${pad2(e % 60)}` });
  }
  return { provider: rule.provider.trim(), modelPrefix, timezone, peak };
}

/** Validate + normalize a peak-hours config. Returns {ok:true, config} or {ok:false, error}. */
export function normalizePeakConfig(raw) {
  if (!isPlainObject(raw)) return { ok: false, error: "config must be a JSON object" };
  if (raw.schemaVersion !== undefined && raw.schemaVersion !== 1) return { ok: false, error: "unsupported schemaVersion" };
  if (raw.auto !== undefined && typeof raw.auto !== "boolean") return { ok: false, error: "auto must be boolean" };
  if (!Array.isArray(raw.rules) || !raw.rules.length) return { ok: false, error: "rules must be a non-empty array" };
  const rules = [];
  for (const r of raw.rules) { const n = normalizeRule(r); if (!n) return { ok: false, error: "invalid rule" }; rules.push(n); }
  const rawOverrides = raw.overrides === undefined ? {} : raw.overrides;
  if (!isPlainObject(rawOverrides)) return { ok: false, error: "overrides must be an object" };
  const rawAsked = raw.asked === undefined ? {} : raw.asked;
  if (!isPlainObject(rawAsked)) return { ok: false, error: "asked must be an object" };
  const overrides = {};
  for (const [rid, ov] of Object.entries(rawOverrides)) {
    if (!isSafePeakRootId(rid) || !isPlainObject(ov)) continue;
    if (typeof ov.windowKey !== "string" || !ov.windowKey) continue;
    if (!PEAK_CHOICES.includes(ov.choice)) continue;
    if (typeof ov.at !== "number" || !Number.isFinite(ov.at)) continue;
    const o = { windowKey: ov.windowKey, choice: ov.choice, at: ov.at };
    if (ov.consumed === true) { o.consumed = true; if (typeof ov.consumedAt === "number" && Number.isFinite(ov.consumedAt)) o.consumedAt = ov.consumedAt; }
    overrides[rid] = o;
  }
  const asked = {};
  for (const [rid, a] of Object.entries(rawAsked)) {
    if (!isSafePeakRootId(rid) || !isPlainObject(a)) continue;
    if (typeof a.windowKey !== "string" || !a.windowKey) continue;
    if (typeof a.at !== "number" || !Number.isFinite(a.at)) continue;
    asked[rid] = { windowKey: a.windowKey, at: a.at };
  }
  return {
    ok: true,
    config: {
      schemaVersion: 1, auto: raw.auto === true, rules, overrides, asked,
      updatedAt: typeof raw.updatedAt === "number" && Number.isFinite(raw.updatedAt) ? raw.updatedAt : null,
    },
  };
}

export function peakHoursPath(prwHome = defaultPrwHome()) { return path.join(String(prwHome), PEAK_HOURS_FILE); }

/** Read peak-hours.json with tolerance: missing/corrupt/unreadable fall back to defaults WITHOUT rewriting the file. */
export function readPeakState(prwHome = defaultPrwHome()) {
  const file = peakHoursPath(prwHome);
  const r = readJsonFileCompat(file);
  if (r.ok) {
    const norm = normalizePeakConfig(r.value);
    if (norm.ok) return { status: "ok", config: norm.config, file };
    return { status: "corrupt", config: defaultPeakConfig(), error: norm.error, file };
  }
  if (r.missing) return { status: "missing", config: defaultPeakConfig(), file };
  const unreadable = typeof r.error === "string" && r.error.startsWith("读取失败");
  return { status: unreadable ? "unreadable" : "corrupt", config: defaultPeakConfig(), error: r.error, file };
}

export function getPeakConfig(prwHome = defaultPrwHome()) { return readPeakState(prwHome).config; }

/** Read-modify-write peak-hours.json atomically. Corrupt/unreadable files are never overwritten. */
export function patchPeakConfig(prwHome, mutator, { now = Date.now() } = {}) {
  const state = readPeakState(prwHome);
  if (state.status === "corrupt" || state.status === "unreadable") {
    throw exposedError("peak-hours.json 损坏或无法读取，已回退默认配置；为避免覆盖损坏文件，本次未写入。请修复或删除后重试。", "peak_hours_corrupt", 409);
  }
  const rawRead = readJsonFileCompat(state.file);
  const rawBase = rawRead.ok && isPlainObject(rawRead.value) ? rawRead.value : {};
  let draft = structuredClone(state.config);
  if (typeof mutator === "function") { const out = mutator(draft); if (out && typeof out === "object") draft = out; }
  const norm = normalizePeakConfig(draft);
  if (!norm.ok) throw exposedError(`peak-hours 配置无效：${norm.error}`, "peak_config_invalid", 400);
  const ts = typeof now === "number" && Number.isFinite(now) ? now : Date.now();
  const out = { ...rawBase, ...norm.config, schemaVersion: 1, updatedAt: ts };
  atomicWriteJson(state.file, out);
  return { ...norm.config, updatedAt: ts };
}

export function setPeakAuto(prwHome, auto, opts = {}) {
  if (typeof auto !== "boolean") throw exposedError("auto must be boolean", "peak_auto_invalid", 400);
  return patchPeakConfig(prwHome, (c) => { c.auto = auto; return c; }, opts);
}

export function recordPeakChoice(prwHome, rootId, choice, windowKey, { now = Date.now() } = {}) {
  if (!isSafePeakRootId(rootId)) throw exposedError("invalid rootId", "peak_root_invalid", 400);
  if (!PEAK_CHOICES.includes(choice)) throw exposedError("choice must be continue_once, continue_window or pause", "peak_choice_invalid", 400);
  if (typeof windowKey !== "string" || !windowKey) throw exposedError("windowKey required", "peak_window_invalid", 400);
  return patchPeakConfig(prwHome, (c) => {
    c.overrides = { ...(c.overrides || {}), [rootId]: { windowKey, choice, at: now } };
    return c;
  }, { now });
}

/** Consume a one-shot continue_once override (marks consumed:true). Returns true only when it was consumed now. */
export function consumePeakChoice(prwHome, rootId, windowKey, { now = Date.now() } = {}) {
  if (!isSafePeakRootId(rootId) || typeof windowKey !== "string" || !windowKey) return false;
  let changed = false;
  try {
    patchPeakConfig(prwHome, (c) => {
      const ov = own(c.overrides || {}, rootId);
      if (!ov || ov.choice !== "continue_once" || ov.windowKey !== windowKey || ov.consumed === true) return c;
      c.overrides[rootId] = { ...ov, consumed: true, consumedAt: now };
      changed = true;
      return c;
    }, { now });
  } catch { return false; }
  return changed;
}

export function markPeakAsked(prwHome, rootId, windowKey, { now = Date.now() } = {}) {
  if (!isSafePeakRootId(rootId) || typeof windowKey !== "string" || !windowKey) return false;
  try {
    patchPeakConfig(prwHome, (c) => { c.asked = { ...(c.asked || {}), [rootId]: { windowKey, at: now } }; return c; }, { now });
    return true;
  } catch { return false; }
}

// ---------- pure evaluation ----------

function rulesOf(config) {
  if (Array.isArray(config)) return config;
  if (isPlainObject(config) && Array.isArray(config.rules)) return config.rules;
  return DEFAULT_RULES;
}
function asConfigObject(config) {
  return isPlainObject(config) ? config : { rules: rulesOf(config), auto: false, overrides: {}, asked: {} };
}
function findRule(rules, provider, model) {
  if (typeof provider !== "string" || !provider || typeof model !== "string" || !model) return null;
  for (const r of rules) {
    if (!isPlainObject(r) || r.provider !== provider) continue;
    const prefix = typeof r.modelPrefix === "string" ? r.modelPrefix : "";
    if (prefix === "" || model.startsWith(prefix)) return r;
  }
  return null;
}

function peakWindowAt(date, rule) {
  const tz = rule.timezone;
  if (!isValidTimezone(tz)) return { isPeak: false, windowKey: null, timezone: null };
  const p = localParts(date, tz);
  for (const w of (Array.isArray(rule.peak) ? rule.peak : [])) {
    const s = tryHhMm(w.start); const e = tryHhMm(w.end);
    if (s === null || e === null || s === e || !Array.isArray(w.days)) continue;
    const days = w.days.map(d => (d === 0 ? 7 : d));
    if (s < e) {
      if (days.includes(p.isoDay) && p.minutes >= s && p.minutes < e) return { isPeak: true, windowKey: `${p.dateStr}|${w.start}-${w.end}`, timezone: tz };
    } else {
      if (days.includes(p.isoDay) && p.minutes >= s) return { isPeak: true, windowKey: `${p.dateStr}|${w.start}-${w.end}`, timezone: tz };
      if (days.includes(p.prevIsoDay) && p.minutes < e) return { isPeak: true, windowKey: `${p.prevDateStr}|${w.start}-${w.end}`, timezone: tz };
    }
  }
  return { isPeak: false, windowKey: null, timezone: tz };
}

function scanNextTransition(date, rule) {
  const cur = peakWindowAt(date, rule).isPeak;
  const t0 = date.getTime();
  let ms = Math.floor(t0 / 60000) * 60000 + 60000;
  const maxSteps = 8 * 24 * 60 + 1;
  for (let i = 0; i < maxSteps; i++, ms += 60000) {
    if (peakWindowAt(new Date(ms), rule).isPeak !== cur) return new Date(ms);
  }
  return null;
}

/** Full peak evaluation for provider/model at `date`. Unknown provider/model/rule -> matched:false, isPeak:false. */
export function evaluatePeak(date, provider, model, config) {
  const d = toDate(date);
  const none = { matched: false, isPeak: false, windowKey: null, nextTransitionAt: null, timezone: null };
  if (!d) return none;
  const rule = findRule(rulesOf(config), provider, model);
  if (!rule) return none;
  const at = peakWindowAt(d, rule);
  if (!at.timezone) return none;
  return {
    matched: true, isPeak: at.isPeak, windowKey: at.isPeak ? at.windowKey : null,
    nextTransitionAt: scanNextTransition(d, rule), timezone: at.timezone,
  };
}

export function isPeakAt(date, provider, model, config) { return evaluatePeak(date, provider, model, config).isPeak === true; }

/** Next peak<->valley flip time; null for unknown provider/model or invalid input. */
export function nextTransition(date, provider, model, config) { return evaluatePeak(date, provider, model, config).nextTransitionAt ?? null; }

// ---------- agent route resolution ----------

export function resolveAgentRoute(agent) {
  try {
    const cur = agent?.model?.current?.();
    if (cur && typeof cur.provider === "string" && cur.provider && typeof cur.model === "string" && cur.model) return { provider: cur.provider, model: cur.model };
  } catch { /* ignore */ }
  try {
    const m = agent?.model;
    if (m && typeof m.provider === "string" && m.provider && typeof m.model === "string" && m.model) return { provider: m.provider, model: m.model };
  } catch { /* ignore */ }
  return null;
}

function validRoute(r) {
  return r && typeof r.provider === "string" && r.provider && typeof r.model === "string" && r.model ? { provider: r.provider, model: r.model } : null;
}

/** Resolve an agent's current model route and whether it is in a peak window. Unknown route -> non-peak (never false-pause). */
export function resolvePeakForAgent(agent, options = {}) {
  let route = validRoute(options.route);
  if (!route && typeof options.routeOf === "function") { try { route = validRoute(options.routeOf(agent)); } catch { route = null; } }
  if (!route) route = resolveAgentRoute(agent);
  if (!route) return { provider: null, model: null, known: false, matched: false, isPeak: false, peakWindowKey: null, windowKey: null, nextTransitionAt: null };
  const cfg = options.config ?? getPeakConfig(options.prwHome ?? defaultPrwHome());
  const ev = evaluatePeak(options.now ?? new Date(), route.provider, route.model, cfg);
  return {
    provider: route.provider, model: route.model, known: true, matched: ev.matched, isPeak: ev.isPeak,
    peakWindowKey: ev.isPeak ? ev.windowKey : null, windowKey: ev.isPeak ? ev.windowKey : null,
    nextTransitionAt: ev.nextTransitionAt, timezone: ev.timezone,
  };
}

// ---------- gate + prompt + view ----------

function validOverride(cfg, rootId, windowKey) {
  if (!isSafePeakRootId(rootId) || typeof windowKey !== "string" || !windowKey) return null;
  const overrides = isPlainObject(cfg?.overrides) ? cfg.overrides : {};
  const ov = own(overrides, rootId);
  if (!isPlainObject(ov) || ov.windowKey !== windowKey || !PEAK_CHOICES.includes(ov.choice)) return null;
  return ov;
}

/**
 * Decide whether an automatic injection is allowed right now.
 * decision: "allow" (reason valley|no_rule|continue_window|continue_once) | "suppress" (auto_pause|choice_pause|asked|continue_once_consumed) | "ask" (non-auto, first time in this peak window).
 */
export function evaluatePeakGate({ config, now = new Date(), provider = null, model = null, rootId = null, auto } = {}) {
  const cfg = asConfigObject(config);
  const autoOn = typeof auto === "boolean" ? auto : cfg.auto === true;
  const ev = evaluatePeak(now, provider, model, cfg);
  const base = {
    matched: ev.matched, isPeak: ev.isPeak, windowKey: ev.isPeak ? ev.windowKey : null,
    nextTransitionAt: ev.nextTransitionAt, timezone: ev.timezone, override: null, auto: autoOn,
  };
  if (!ev.matched) return { ...base, decision: "allow", reason: "no_rule" };
  if (!ev.isPeak) return { ...base, decision: "allow", reason: "valley" };
  const override = validOverride(cfg, rootId, ev.windowKey);
  if (override) base.override = { ...override };
  if (override) {
    if (override.choice === "continue_window") return { ...base, decision: "allow", reason: "continue_window" };
    if (override.choice === "continue_once") {
      if (override.consumed === true) return { ...base, decision: "suppress", reason: "continue_once_consumed" };
      return { ...base, decision: "allow", reason: "continue_once" };
    }
    if (override.choice === "pause") return { ...base, decision: "suppress", reason: "choice_pause" };
  }
  if (autoOn) return { ...base, decision: "suppress", reason: "auto_pause" };
  const asked = isSafePeakRootId(rootId) && isPlainObject(cfg.asked) ? own(cfg.asked, rootId) : null;
  if (isPlainObject(asked) && asked.windowKey === ev.windowKey) return { ...base, decision: "suppress", reason: "asked" };
  return { ...base, decision: "ask", reason: "ask" };
}

function fmtLocal(date, tz) {
  try {
    return new Intl.DateTimeFormat("zh-CN", { timeZone: tz || "Asia/Shanghai", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(date);
  } catch { return date.toISOString(); }
}

export function peakAskPrompt({ taskId = "", rootId = "", windowKey = "", nextTransitionAt = null, timezone = "Asia/Shanghai" } = {}) {
  const next = nextTransitionAt === null || nextTransitionAt === undefined ? null : new Date(nextTransitionAt);
  const nextTxt = next && !Number.isNaN(next.getTime()) ? `${fmtLocal(next, timezone)}（${next.toISOString()}）` : "下一个谷值开始";
  const rid = typeof rootId === "string" && rootId ? rootId : "<rootId>";
  return `[PRW 峰谷提示] 当前模型处于峰值时段（本窗口 ${windowKey || "未知"}，下一次峰谷切换：${nextTxt}），任务 ${taskId || "（未知）"} 的自动巡检/自动推进已暂停。请调用 ask_user_question 询问用户希望如何处理本峰值窗口（不要自行替用户决定）：
1) 暂停到谷值（默认/推荐）：保持暂停，到谷值自动恢复；
2) 继续本次：仅放行下一次自动注入，之后仍按峰值暂停且本窗口不重复询问；
3) 本时段继续：本峰值窗口内照常自动推进，进入谷值/下一个峰值窗口后失效。
收到用户回答后请立即按回答记录（pause=暂停到谷值 / continue_once=继续本次 / continue_window=本时段继续）：
- API（推荐）：POST /api/prw-progress/peak，body {"sessionId":"${rid}","action":"choice","choice":"<pause|continue_once|continue_window>"}
- 或 CLI：node bin/prw-peak.mjs choice --root ${rid} --choice <pause|continue_once|continue_window>
本窗口已提示过，不会重复询问；用户未回答时保持暂停到谷值。`;
}

/** Status view for GET /api/prw-progress/peak and CLI status. Override is only shown while valid for the current peak window. */
export function viewPeakStatus({ prwHome = defaultPrwHome(), now = new Date(), provider = null, model = null, rootId = null } = {}) {
  const state = readPeakState(prwHome);
  const cfg = state.config;
  const d = toDate(now) ?? new Date();
  const ev = evaluatePeak(d, provider, model, cfg);
  const ov = ev.isPeak ? validOverride(cfg, rootId, ev.windowKey) : null;
  return {
    auto: cfg.auto === true,
    provider: typeof provider === "string" && provider ? provider : null,
    model: typeof model === "string" && model ? model : null,
    now: d.toISOString(),
    isPeak: ev.isPeak === true,
    peakWindowKey: ev.isPeak ? ev.windowKey : null,
    nextTransitionAt: ev.nextTransitionAt ? ev.nextTransitionAt.toISOString() : null,
    override: ov ? { ...ov } : null,
    rules: cfg.rules,
    updatedAt: typeof cfg.updatedAt === "number" ? cfg.updatedAt : null,
    configStatus: state.status,
  };
}

/** Scan a peak config for obvious secret-looking keys? Not needed: config only carries whitelisted fields on write. */
export function peakConfigPath(prwHome = defaultPrwHome()) { return peakHoursPath(prwHome); }
