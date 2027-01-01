// Auto-advance: merged "plugin-owned watchdog + timeout auto-resume" switch (profile-level, default ON).
// The watchdog never creates host Schedule rows; legacy Lead-created watchdog rows are only paused via
// an explicit id handover and recorded in the plugin ledger. Ordinary user schedules are never touched.
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createResumeLimiter, isPrwAutoResumeAgent } from "./prw-auto-resume.mjs";
import { appendLog } from "./prw-progress.mjs";
import { defaultPrwHome, atomicWriteJson } from "./prw-consent.mjs";
import { readJsonFileCompat, stripJsonText } from "./prw-json-compat.mjs";
import {
  readPeakState, evaluatePeakGate, consumePeakChoice, markPeakAsked, peakAskPrompt, resolveAgentRoute,
} from "./prw-peak-hours.mjs";

export const AUTO_ADVANCE_FILE = "auto-advance.json";
export const WATCHDOG_LEDGER_FILE = "watchdog-ledger.json";
export const WATCHDOG_INTERVAL_MS = 300_000;
export const WATCHDOG_STALE_MS = 600_000;
export const WATCHDOG_LIMIT = 3;
export const WATCHDOG_WINDOW_MS = 10 * 60 * 1000;
export const WATCHDOG_LOG_FILE = "watchdog-log.jsonl";
export const HEARTBEAT_LOG_MS = 30 * 60 * 1000;
const TERMINAL_STAGE = /^(done|complete|completed|accepted|finished|closed|archived)$/i;
const FAILED_STAGE = /^(failed|error|aborted)$/i;

export function autoAdvanceStatePath(prwHome = defaultPrwHome()) { return path.join(prwHome, AUTO_ADVANCE_FILE); }
export function watchdogLedgerPath(prwHome = defaultPrwHome()) { return path.join(prwHome, WATCHDOG_LEDGER_FILE); }
export function watchdogLogPath(prwHome = defaultPrwHome()) { return path.join(prwHome, WATCHDOG_LOG_FILE); }

const RESULT_ENUM = new Set(["normal", "injected", "rate_limited", "error", "peak_pause", "peak_ask"]);
const LOG_RESULT_ENUM = new Set(["normal", "injected", "rate_limited", "error", "switch", "peak_pause", "peak_ask"]);
export function emptyAutoAdvanceRuntime() { return { lastCheckAt: null, lastCheckResult: null, nextCheckAt: null, lastHeartbeatResult: null, heartbeatLogAt: null, lastError: null, lastFiredAt: null, recent: [] }; }
const numOrNull = (v) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);
export function sanitizeAutoAdvanceRuntime(raw, { safe = false } = {}) {
  const o = emptyAutoAdvanceRuntime(); if (!raw || typeof raw !== "object") return o;
  o.lastCheckAt = numOrNull(raw.lastCheckAt); o.lastCheckResult = RESULT_ENUM.has(raw.lastCheckResult) ? raw.lastCheckResult : null;
  o.nextCheckAt = numOrNull(raw.nextCheckAt); o.lastHeartbeatResult = RESULT_ENUM.has(raw.lastHeartbeatResult) ? raw.lastHeartbeatResult : null; o.heartbeatLogAt = numOrNull(raw.heartbeatLogAt);
  const err = raw.lastError; if (err && typeof err === "object" && numOrNull(err.at) !== null && ["stale", "rate_limited", "error", "peak_pause"].includes(err.reason)) o.lastError = { at: numOrNull(err.at), taskId: typeof err.taskId === "string" ? err.taskId : null, reason: err.reason };
  const f = raw.lastFiredAt; if (f && typeof f === "object" && numOrNull(f.at) !== null && typeof f.taskId === "string") o.lastFiredAt = safe ? { at: numOrNull(f.at), taskId: f.taskId } : { at: numOrNull(f.at), taskId: f.taskId, sessionId: typeof f.sessionId === "string" ? f.sessionId : "" };
  if (Array.isArray(raw.recent)) o.recent = raw.recent.filter(r => r && typeof r === "object" && numOrNull(r.at) !== null && RESULT_ENUM.has(r.result)).slice(-10).map(r => { const x = { at: numOrNull(r.at), result: r.result }; if (typeof r.taskId === "string") x.taskId = r.taskId; return x; });
  return o;
}
export function readAutoAdvanceRuntime(stateFile = autoAdvanceStatePath(), { safe = false } = {}) { const r = readJsonFileCompat(stateFile); if (!r.ok) return emptyAutoAdvanceRuntime(); const j = r.value; return sanitizeAutoAdvanceRuntime(j && j.runtime, { safe }); }
export function patchAutoAdvanceRuntime(stateFile, fn) {
  let j = {}; const r = readJsonFileCompat(stateFile); if (r.ok) j = r.value; /* missing/corrupt tolerated; file is plugin-owned state */
  if (!j || typeof j !== "object" || Array.isArray(j)) j = {};
  if (typeof j.enabled !== "boolean") j.enabled = true;
  const cur = sanitizeAutoAdvanceRuntime(j.runtime); const next = typeof fn === "function" ? fn(cur) : { ...cur, ...fn };
  const out = { schemaVersion: 1, ...j, runtime: sanitizeAutoAdvanceRuntime(next), updatedAt: Date.now() };
  try { atomicWriteJson(stateFile, out); } catch { /* best-effort status */ }
  return sanitizeAutoAdvanceRuntime(out.runtime);
}
/** Missing file => default ON. Corrupt/unreadable => fail-closed OFF. */
export function readAutoAdvanceState(stateFile = autoAdvanceStatePath()) {
  const r = readJsonFileCompat(stateFile);
  if (r.ok) { const j = r.value; if (j && typeof j === "object" && !Array.isArray(j) && typeof j.enabled === "boolean") return { enabled: j.enabled, valid: true, runtime: sanitizeAutoAdvanceRuntime(j.runtime) }; }
  else if (r.missing) return { enabled: true, valid: true, missing: true, runtime: emptyAutoAdvanceRuntime() };
  return { enabled: false, valid: false, runtime: emptyAutoAdvanceRuntime() };
}
export function isAutoAdvanceEnabled(stateFile = autoAdvanceStatePath()) { return readAutoAdvanceState(stateFile).enabled === true; }
export function writeAutoAdvanceEnabled(stateFile, enabled) {
  if (typeof enabled !== "boolean") { const e = new Error("enabled must be boolean"); e.expose = true; throw e; }
  let j = {}; const r = readJsonFileCompat(stateFile); if (r.ok) j = r.value;
  if (!j || typeof j !== "object" || Array.isArray(j)) j = {};
  atomicWriteJson(stateFile, { schemaVersion: 1, ...j, enabled, updatedAt: Date.now() });
  return enabled;
}
export function appendWatchdogLog(prwHome, entry) {
  try { const file = watchdogLogPath(prwHome); fs.mkdirSync(prwHome, { recursive: true }); fs.appendFileSync(file, JSON.stringify({ ts: new Date(entry.at).toISOString(), runType: "自检", ...entry }) + "\n", "utf8"); try { const lines = fs.readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean); if (lines.length > 500) fs.writeFileSync(file, lines.slice(-500).join("\n") + "\n", "utf8"); } catch { /* ignore */ } } catch { /* best-effort */ }
}
export function readWatchdogLog(prwHome = defaultPrwHome(), limit = 200) {
  try { const lines = stripJsonText(fs.readFileSync(watchdogLogPath(prwHome), "utf8")).split(/\r?\n/).map(l => l.trim()).filter(Boolean).slice(-limit); const out = []; for (const l of lines) { try { const e = JSON.parse(l); if (e && typeof e === "object" && typeof e.at === "number" && LOG_RESULT_ENUM.has(e.result)) out.push({ at: e.at, result: e.result, taskId: typeof e.taskId === "string" ? e.taskId : null, summary: typeof e.summary === "string" ? e.summary : "", detail: typeof e.detail === "string" ? e.detail : "" }); } catch { /* skip */ } } return out; } catch { return []; }
}
export function isPrwRootSessionAgent(agent) {
  const header = agent?.session?.header;
  return Boolean(header && typeof header === "object" && typeof header.id === "string" && header.id && !header.origin && !header.parentSession);
}
export function safeTaskId(id) { return typeof id === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id) && !id.includes(".."); }

/** Read bound tasks (status.watchSessionId === sessionId) for one workspace. Never throws. */
export function readBoundTasks(workspaceDir, sessionId) {
  const out = [];
  if (!workspaceDir || !sessionId) return out;
  const root = path.join(workspaceDir, ".dsh", "tasks");
  let ents = [];
  try { ents = fs.readdirSync(root, { withFileTypes: true }); } catch { return out; }
  for (const ent of ents) {
    if (!ent.isDirectory() || !safeTaskId(ent.name)) continue;
    const dir = path.join(root, ent.name);
    const r = readJsonFileCompat(path.join(dir, "status.json"));
    const status = r.ok ? r.value : null;
    if (status && typeof status === "object" && !Array.isArray(status) && status.watchSessionId === sessionId) out.push({ id: ent.name, dir, status });
  }
  return out;
}

export function isActiveBoundTask(status) {
  if (!status || typeof status !== "object") return false;
  if (status.failed === true) return false;
  const stage = String(status.stage ?? "");
  if (TERMINAL_STAGE.test(stage) || FAILED_STAGE.test(stage)) return false;
  if (Array.isArray(status.blockers) && status.blockers.length) return false;
  if (Array.isArray(status.needsDecision) && status.needsDecision.length) return false;
  return true;
}

export function taskLastActivityMs(dir) {
  let m = 0;
  for (const f of ["status.json", "execution-plan.json"]) { try { m = Math.max(m, fs.statSync(path.join(dir, f)).mtimeMs); } catch { /* ignore */ } }
  let logAt = 0;
  try { const lines = stripJsonText(fs.readFileSync(path.join(dir, "PROJECT-LOG.jsonl"), "utf8")).split(/\r?\n/).map(l => l.trim()); for (const line of lines) { if (!line) continue; try { const e = JSON.parse(line); if (!e || e.type === "watchdog") continue; const t = typeof e.ts === "string" ? Date.parse(e.ts) : NaN; if (Number.isFinite(t)) logAt = Math.max(logAt, t); } catch { /* skip malformed */ } } } catch { /* ignore */ }
  return Math.max(m, logAt);
}
export function watchdogFollowup(taskId, minutes) {
  return {
    role: "user",
    source: { kind: "prw-watchdog" },
    content: [{ type: "text", text: `[PRW 自动巡检] 任务 ${taskId} 已约 ${minutes} 分钟没有进度更新，且当前 Lead 处于空闲。请按已授权规则自查是否空转/停转/漂移（RUNBOOK、任务文件 mtime、子代理状态、最近日志）；正常则简短记录并继续，确实卡住则按授权自行恢复或如实停报；不要为此重启已完成/等待用户决定/硬停的任务，不要新建或修改任何看门狗 Schedule（看门狗由插件托管）。` }],
  };
}

/**
 * Plugin-owned watchdog controller. It never calls any Schedule service API.
 * @param {object} options
 */
export function createAutoAdvanceController(options = {}) {
  const ctx = options.ctx;
  const stateFile = options.stateFile ?? autoAdvanceStatePath();
  const prwHome = options.prwHome ?? path.dirname(stateFile);
  const intervalMs = options.intervalMs ?? WATCHDOG_INTERVAL_MS;
  const staleMs = options.staleMs ?? WATCHDOG_STALE_MS;
  const now = options.now ?? (() => Date.now());
  const setIntervalFn = options.setIntervalFn ?? setInterval;
  const clearIntervalFn = options.clearIntervalFn ?? clearInterval;
  const isAllowed = options.isAllowed ?? (() => true);
  const randomId = options.randomUUID ?? randomUUID;
  const onAnomaly = options.onWatchdogAnomaly ?? null;
  const limiter = createResumeLimiter({ limit: WATCHDOG_LIMIT, windowMs: WATCHDOG_WINDOW_MS, now });
  const peakRouteOf = typeof options.peakRouteOf === "function" ? options.peakRouteOf : ((agent) => { try { return resolveAgentRoute(agent); } catch { return null; } });
  const onWatchdogInjected = typeof options.onWatchdogInjected === "function" ? options.onWatchdogInjected : null;
  const peakAskedLocal = new Map();
  const agents = new Map();
  let timer = null;
  let started = false;
  let disposed = false;
  let state = readAutoAdvanceState(stateFile);

  function refresh() { state = readAutoAdvanceState(stateFile); return state.enabled; }
  function clearTimer() { if (timer !== null) { try { clearIntervalFn(timer); } catch { /* ignore */ } timer = null; } }
  function start() {
    if (disposed || timer !== null) return;
    if (!refresh() || !isAllowed()) return;
    timer = setIntervalFn(() => { try { tick(); } catch { /* ignore */ } }, intervalMs);
    if (timer && typeof timer.unref === "function") timer.unref();
    try { const t = now(); patchAutoAdvanceRuntime(stateFile, r => ({ ...r, nextCheckAt: t + intervalMs })); } catch { /* ignore */ }
  }
  function stop() { clearTimer(); try { patchAutoAdvanceRuntime(stateFile, r => ({ ...r, nextCheckAt: null })); } catch { /* ignore */ } }
  function setEnabled(enabled) {
    writeAutoAdvanceEnabled(stateFile, enabled);
    state = { enabled, valid: true };
    try { appendWatchdogLog(prwHome, { at: now(), result: "switch", taskId: null, summary: enabled ? "自动推进 已开启" : "自动推进 已暂停", detail: enabled ? "开启插件自有看门狗（定时检查 + 超时内部拉起）；不向对话发送正常心跳。" : "关闭：停止新的检查/注入，不撤回已发出的消息。" }); } catch { /* ignore */ }
    if (enabled) start(); else stop();
    return enabled;
  }
  function getEnabled() { return refresh(); }

  function workspaceOf(agent) {
    try { const wd = ctx?.get?.("workingDirectory") ?? ctx?.workingDirectory; return wd?.get?.(agent.session) ?? null; } catch { return null; }
  }

  function tick() {
    try { return tickInner(); } catch (e) {
      const t = (() => { try { return now(); } catch { return Date.now(); } })();
      try { patchAutoAdvanceRuntime(stateFile, r => ({ ...r, lastCheckAt: t, lastCheckResult: "error", nextCheckAt: r.nextCheckAt == null ? null : t + intervalMs, lastError: { at: t, taskId: null, reason: "error" }, recent: [...r.recent, { at: t, result: "error" }].slice(-10) })); } catch { /* ignore */ }
      try { appendWatchdogLog(prwHome, { at: t, result: "error", taskId: null, summary: "看门狗自检异常", detail: String(e && e.message || e).slice(0, 200) }); } catch { /* ignore */ }
      return { sent: 0, result: "error" };
    }
  }
  function peakRoute(agent) {
    try {
      const r = peakRouteOf(agent);
      if (r && typeof r.provider === "string" && r.provider && typeof r.model === "string" && r.model) return r;
    } catch { /* ignore */ }
    return null;
  }
  function tickInner() {
    if (disposed || !refresh() || !isAllowed()) return { sent: 0 };
    const t = now();
    let sent = 0; let asked = 0; let peakPaused = 0; let blockedByRate = 0;
    let anchorTask = null; let firedInfo = null; let rateInfo = null; let askInfo = null; let pauseInfo = null;
    let peakCfg = null;
    try { peakCfg = readPeakState(prwHome).config; } catch { peakCfg = null; }
    for (const [id, agent] of [...agents.entries()]) {
      try {
        if (!agent || agent.status !== "idle") continue;
        if (!isPrwAutoResumeAgent(agent, ctx)) continue;
        const sessionId = agent?.session?.header?.id; const ws = workspaceOf(agent);
        if (!sessionId || !ws) continue;
        for (const task of readBoundTasks(ws, sessionId)) {
          if (!isActiveBoundTask(task.status)) continue;
          if (!anchorTask) anchorTask = task;
          const last = taskLastActivityMs(task.dir);
          if (!last || t - last < staleMs) continue;
          // ---- peak/valley gate: only skips plugin automatic injections; never interrupts a running turn.
          let gate = null;
          try {
            const route = peakRoute(agent);
            gate = evaluatePeakGate({ config: peakCfg, now: new Date(t), provider: route?.provider ?? null, model: route?.model ?? null, rootId: sessionId });
          } catch { gate = null; }
          if (gate && gate.isPeak && gate.decision !== "allow") {
            if (gate.decision === "ask" && gate.windowKey && peakAskedLocal.get(sessionId) !== gate.windowKey) {
              try {
                agent.followup({
                  id: randomId(), role: "user", source: { kind: "prw-peak" },
                  content: [{ type: "text", text: peakAskPrompt({ taskId: task.id, rootId: sessionId, windowKey: gate.windowKey, nextTransitionAt: gate.nextTransitionAt, timezone: gate.timezone || "Asia/Shanghai" }) }],
                });
                peakAskedLocal.set(sessionId, gate.windowKey);
                try { markPeakAsked(prwHome, sessionId, gate.windowKey, { now: t }); } catch { /* in-memory map prevents duplicate asks when config is corrupt/unwritable */ }
                asked++; askInfo = { at: t, taskId: task.id, sessionId };
                try { onWatchdogInjected?.({ taskId: task.id, sessionId, agent, kind: "peak_ask" }); } catch { /* ignore */ }
              } catch { /* followup failed: leave unasked so the next tick retries */ }
              continue;
            }
            peakPaused++;
            pauseInfo = { at: t, taskId: task.id, sessionId, windowKey: gate.windowKey, reason: gate.reason };
            continue;
          }
          if (!limiter.allow(agent.id ?? id)) { blockedByRate++; rateInfo = { at: t, taskId: task.id }; continue; }
          try { agent.followup({ id: randomId(), ...watchdogFollowup(task.id, Math.max(1, Math.round((t - last) / 60000))) }); } catch { continue; }
          if (gate && gate.reason === "continue_once" && gate.windowKey) { try { consumePeakChoice(prwHome, sessionId, gate.windowKey, { now: t }); } catch { /* ignore */ } }
          sent++; firedInfo = { at: t, taskId: task.id, sessionId };
          try { onWatchdogInjected?.({ taskId: task.id, sessionId, agent, kind: "watchdog" }); } catch { /* ignore */ }
          try { onAnomaly?.({ taskId: task.id, workspaceDir: ws, sessionId, agent, minutes: Math.round((t - last) / 60000) }); } catch { /* ignore */ }
        }
      } catch { /* per-agent isolation */ }
    }
    const result = sent > 0 ? "injected" : (asked > 0 ? "peak_ask" : (peakPaused > 0 ? "peak_pause" : (blockedByRate > 0 ? "rate_limited" : "normal")));
    try {
      const cur = readAutoAdvanceRuntime(stateFile);
      const recentBase = cur.recent || [];
      const skipRecent = (result === "rate_limited" || result === "peak_pause" || result === "peak_ask") && recentBase.some(x => x.result === result && t - x.at < 60_000);
      const recentEntry = result === "injected" ? { at: t, result, taskId: firedInfo.taskId }
        : result === "rate_limited" ? { at: t, result, taskId: rateInfo.taskId }
        : result === "peak_pause" ? { at: t, result, taskId: pauseInfo ? pauseInfo.taskId : null }
        : result === "peak_ask" ? { at: t, result, taskId: askInfo ? askInfo.taskId : null }
        : { at: t, result };
      const recentNext = skipRecent ? recentBase : [...recentBase, recentEntry];
      const next = { ...cur, lastCheckAt: t, lastCheckResult: result, nextCheckAt: t + intervalMs, recent: recentNext.slice(-10) };
      if (result === "injected") { next.lastFiredAt = { at: t, taskId: firedInfo.taskId, sessionId: firedInfo.sessionId }; next.lastError = { at: t, taskId: firedInfo.taskId, reason: "stale" }; }
      else if (result === "rate_limited") next.lastError = { at: t, taskId: rateInfo ? rateInfo.taskId : null, reason: "rate_limited" };
      else if (result === "peak_pause") next.lastError = { at: t, taskId: pauseInfo ? pauseInfo.taskId : null, reason: "peak_pause" };
      let doLog = false; let logEntry = null;
      if (result === "normal") {
        if (anchorTask) { const changed = cur.lastHeartbeatResult !== "normal"; const due = !cur.heartbeatLogAt || t - cur.heartbeatLogAt >= HEARTBEAT_LOG_MS; if (changed || due) { next.lastHeartbeatResult = "normal"; next.heartbeatLogAt = t; doLog = true; logEntry = { at: t, result: "normal", taskId: anchorTask.id, summary: "心跳正常，未注入", detail: "看门狗自检：无到期未更新任务；静默，不向对话发送消息。" }; } }
      } else if (result === "injected") { next.lastHeartbeatResult = "injected"; next.heartbeatLogAt = t; doLog = true; logEntry = { at: t, result: "injected", taskId: firedInfo.taskId, summary: `已内部注入自查提醒（任务 ${firedInfo.taskId}）`, detail: "向绑定会话发送一次内部工作提示（prw-watchdog）；不向用户对话发正常心跳。" }; }
      else if (result === "peak_pause") {
        const changed = cur.lastHeartbeatResult !== "peak_pause"; const due = !cur.heartbeatLogAt || t - cur.heartbeatLogAt >= HEARTBEAT_LOG_MS;
        if (changed || due) { next.lastHeartbeatResult = "peak_pause"; next.heartbeatLogAt = t; doLog = true; logEntry = { at: t, result: "peak_pause", taskId: pauseInfo ? pauseInfo.taskId : null, summary: "峰值时段暂停自动推进（静默）", detail: `当前模型处于峰值窗口且无本窗口 continue_window 覆盖（原因 ${pauseInfo ? pauseInfo.reason : "peak"}）；不注入自动巡检，谷值后自动恢复。` }; }
      }
      else if (result === "peak_ask") {
        next.lastHeartbeatResult = "peak_ask"; next.heartbeatLogAt = t; doLog = true;
        logEntry = { at: t, result: "peak_ask", taskId: askInfo ? askInfo.taskId : null, summary: "峰值时段：已注入一次询问提示（非自动模式）", detail: "注入 prw-peak 提示至 PRW 根会话；请 Lead 用 ask_user_question 询问用户：暂停到谷值（默认）/继续本次/本时段继续；本峰值窗口不重复询问。" };
      }
      else if (result === "rate_limited") { const recentLog = cur.lastHeartbeatResult === "rate_limited" && cur.heartbeatLogAt && t - cur.heartbeatLogAt < 60_000; if (!recentLog) { next.lastHeartbeatResult = "rate_limited"; next.heartbeatLogAt = t; doLog = true; logEntry = { at: t, result: "rate_limited", taskId: rateInfo ? rateInfo.taskId : null, summary: "限频跳过：3 次/10 分钟窗口内已达上限", detail: "未注入；窗口滚动后再评估。" }; } }
      patchAutoAdvanceRuntime(stateFile, () => next);
      if (doLog && logEntry) appendWatchdogLog(prwHome, logEntry);
    } catch { /* status/log best-effort */ }
    return { sent, result, asked, peakPaused };
  }

  const offs = [];
  try {
    offs.push(ctx.on("agent/created", (payload) => {
      try { if (!isAllowed()) return; const agent = payload?.agent; if (agent && isPrwAutoResumeAgent(agent, ctx) && isPrwRootSessionAgent(agent)) agents.set(agent.id, agent); } catch { /* ignore */ }
    }));
    offs.push(ctx.on("agent/disposed", (payload) => { try { if (payload?.agent?.id) { agents.delete(payload.agent.id); limiter.reset(payload.agent.id); } } catch { /* ignore */ } }));
  } catch { /* ignore */ }

  return {
    start, stop, tick, getEnabled, setEnabled, limiter, getRuntime: () => readAutoAdvanceRuntime(stateFile, { safe: true }),
    tracked: () => [...agents.keys()],
    isRunning: () => timer !== null,
    dispose() { disposed = true; clearTimer(); try { patchAutoAdvanceRuntime(stateFile, r => ({ ...r, nextCheckAt: null })); } catch { /* ignore */ } for (const off of offs) { try { if (typeof off === "function") off(); } catch { /* ignore */ } } agents.clear(); limiter.clear(); },
  };
}

export function readLedger(file = watchdogLedgerPath()) {
  const r = readJsonFileCompat(file); const j = r.ok ? r.value : null;
  if (j && Array.isArray(j.retired)) return { retired: j.retired, handovers: Array.isArray(j.handovers) ? j.handovers : [] };
  return { retired: [], handovers: [] };
}

/**
 * Explicit-id handover of one legacy Lead-created watchdog Schedule row:
 * verify -> pause -> verify paused -> record in plugin ledger. Never lists or scans schedules.
 */
export async function handoverLegacyWatchdog({ scheduleService, id, sessionId, stateFile = watchdogLedgerPath(), now = () => Date.now() } = {}) {
  if (!scheduleService || typeof scheduleService.view !== "function" || typeof scheduleService.edit !== "function") return { ok: false, error: "schedule_service_unavailable" };
  if (typeof id !== "string" || !id.trim()) { const e = new Error("schedule id required"); e.expose = true; throw e; }
  if (typeof sessionId !== "string" || !sessionId.trim()) { const e = new Error("sessionId required"); e.expose = true; throw e; }
  const ledger = readLedger(stateFile);
  if (ledger.retired.some(r => r.id === id)) return { ok: true, already: true, id };
  let view;
  try { view = await scheduleService.view({ id }); } catch { return { ok: false, error: "view_failed", id }; }
  if (!view || view.code === "schedule_not_found" || view.id !== id) return { ok: false, error: "not_found", id };
  const target = view.target;
  if (!target || target.kind !== "session" || target.sessionId !== sessionId) return { ok: false, error: "target_mismatch", id };
  if (view.status === "ended") return { ok: false, error: "ended", id };
  if (view.status === "active") {
    let res;
    try { res = await scheduleService.edit({ id, action: "update", patch: { active: false }, expectedUpdatedAt: view.updatedAt }); }
    catch { return { ok: false, error: "pause_failed", id }; }
    if (res && res.code && res.code !== undefined && res.status === undefined) return { ok: false, error: res.code === "schedule_conflict" ? "conflict" : "pause_failed", id };
    let after;
    try { after = await scheduleService.view({ id }); } catch { return { ok: false, error: "verify_failed", id }; }
    if (!after || after.status !== "paused") return { ok: false, error: "pause_unconfirmed", id };
    ledger.retired.push({ id, sessionId, handedOverAt: now(), pausedAt: now(), updatedAt: after.updatedAt ?? null });
  } else {
    ledger.retired.push({ id, sessionId, handedOverAt: now(), pausedAt: view.updatedAt ?? null, updatedAt: view.updatedAt ?? null, alreadyPaused: true });
  }
  try { atomicWriteJson(stateFile, { schemaVersion: 1, retired: ledger.retired }); } catch { return { ok: false, error: "ledger_write_failed", id }; }
  return { ok: true, id, retired: ledger.retired.length };
}
