// Auto-advance: merged "plugin-owned watchdog + timeout auto-resume" switch (profile-level, default ON).
// The watchdog never creates host Schedule rows; legacy Lead-created watchdog rows are only paused via
// an explicit id handover and recorded in the plugin ledger. Ordinary user schedules are never touched.
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createResumeLimiter, isPrwAutoResumeAgent } from "./prw-auto-resume.mjs";
import { appendLog } from "./prw-progress.mjs";
import { defaultPrwHome, atomicWriteJson } from "./prw-consent.mjs";

export const AUTO_ADVANCE_FILE = "auto-advance.json";
export const WATCHDOG_LEDGER_FILE = "watchdog-ledger.json";
export const WATCHDOG_INTERVAL_MS = 300_000;
export const WATCHDOG_STALE_MS = 600_000;
export const WATCHDOG_LIMIT = 3;
export const WATCHDOG_WINDOW_MS = 10 * 60 * 1000;
const TERMINAL_STAGE = /^(done|complete|completed|accepted|finished|closed|archived)$/i;
const FAILED_STAGE = /^(failed|error|aborted)$/i;

export function autoAdvanceStatePath(prwHome = defaultPrwHome()) { return path.join(prwHome, AUTO_ADVANCE_FILE); }
export function watchdogLedgerPath(prwHome = defaultPrwHome()) { return path.join(prwHome, WATCHDOG_LEDGER_FILE); }

/** Missing file => default ON. Corrupt/unreadable => fail-closed OFF. */
export function readAutoAdvanceState(stateFile = autoAdvanceStatePath()) {
  try {
    const j = JSON.parse(fs.readFileSync(stateFile, "utf8"));
    if (j && typeof j.enabled === "boolean") return { enabled: j.enabled, valid: true };
  } catch (e) { if (e && e.code === "ENOENT") return { enabled: true, valid: true, missing: true }; }
  return { enabled: false, valid: false };
}
export function isAutoAdvanceEnabled(stateFile = autoAdvanceStatePath()) { return readAutoAdvanceState(stateFile).enabled === true; }
export function writeAutoAdvanceEnabled(stateFile, enabled) {
  if (typeof enabled !== "boolean") { const e = new Error("enabled must be boolean"); e.expose = true; throw e; }
  atomicWriteJson(stateFile, { schemaVersion: 1, enabled, updatedAt: Date.now() });
  return enabled;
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
    try {
      const status = JSON.parse(fs.readFileSync(path.join(dir, "status.json"), "utf8"));
      if (status && status.watchSessionId === sessionId) out.push({ id: ent.name, dir, status });
    } catch { /* skip malformed */ }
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
  let max = 0;
  for (const f of ["status.json", "PROJECT-LOG.jsonl"]) {
    try { max = Math.max(max, fs.statSync(path.join(dir, f)).mtimeMs); } catch { /* ignore */ }
  }
  return max;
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
  const intervalMs = options.intervalMs ?? WATCHDOG_INTERVAL_MS;
  const staleMs = options.staleMs ?? WATCHDOG_STALE_MS;
  const now = options.now ?? (() => Date.now());
  const setIntervalFn = options.setIntervalFn ?? setInterval;
  const clearIntervalFn = options.clearIntervalFn ?? clearInterval;
  const isAllowed = options.isAllowed ?? (() => true);
  const randomId = options.randomUUID ?? randomUUID;
  const onAnomaly = options.onWatchdogAnomaly ?? null;
  const limiter = createResumeLimiter({ limit: WATCHDOG_LIMIT, windowMs: WATCHDOG_WINDOW_MS, now });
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
  }
  function stop() { clearTimer(); }
  function setEnabled(enabled) {
    writeAutoAdvanceEnabled(stateFile, enabled);
    state = { enabled, valid: true };
    if (enabled) start(); else stop();
    return enabled;
  }
  function getEnabled() { return refresh(); }

  function workspaceOf(agent) {
    try { const wd = ctx?.get?.("workingDirectory") ?? ctx?.workingDirectory; return wd?.get?.(agent.session) ?? null; } catch { return null; }
  }

  function tick() {
    if (disposed || !refresh() || !isAllowed()) return { sent: 0 };
    const t = now();
    let sent = 0;
    for (const [id, agent] of [...agents.entries()]) {
      try {
        if (!agent || agent.status !== "idle") continue;
        if (!isPrwAutoResumeAgent(agent, ctx)) continue;
        const sessionId = agent?.session?.header?.id;
        const ws = workspaceOf(agent);
        if (!sessionId || !ws) continue;
        for (const task of readBoundTasks(ws, sessionId)) {
          if (!isActiveBoundTask(task.status)) continue;
          const last = taskLastActivityMs(task.dir);
          if (!last || t - last < staleMs) continue;
          if (!limiter.allow(agent.id ?? id)) continue;
          try {
            agent.followup({ id: randomId(), ...watchdogFollowup(task.id, Math.max(1, Math.round((t - last) / 60000))) });
          } catch { continue; }
          sent++;
          try { appendLog(task.dir, { actor: "自动推进", type: "watchdog", message: `插件看门狗：任务 ${task.id} 约 ${Math.round((t - last) / 60000)} 分钟无更新，已向绑定会话发送一次自查提醒（3 次/10 分钟限频）。` }); } catch { /* ignore */ }
          try { onAnomaly?.({ taskId: task.id, workspaceDir: ws, sessionId, agent, minutes: Math.round((t - last) / 60000) }); } catch { /* ignore */ }
        }
      } catch { /* per-agent isolation */ }
    }
    return { sent };
  }

  const offs = [];
  try {
    offs.push(ctx.on("agent/created", (payload) => {
      try { if (!isAllowed()) return; const agent = payload?.agent; if (agent && isPrwAutoResumeAgent(agent, ctx) && isPrwRootSessionAgent(agent)) agents.set(agent.id, agent); } catch { /* ignore */ }
    }));
    offs.push(ctx.on("agent/disposed", (payload) => { try { if (payload?.agent?.id) { agents.delete(payload.agent.id); limiter.reset(payload.agent.id); } } catch { /* ignore */ } }));
  } catch { /* ignore */ }

  return {
    start, stop, tick, getEnabled, setEnabled, limiter,
    tracked: () => [...agents.keys()],
    isRunning: () => timer !== null,
    dispose() { disposed = true; clearTimer(); for (const off of offs) { try { if (typeof off === "function") off(); } catch { /* ignore */ } } agents.clear(); limiter.clear(); },
  };
}

export function readLedger(file = watchdogLedgerPath()) {
  try { const j = JSON.parse(fs.readFileSync(file, "utf8")); if (j && Array.isArray(j.retired)) return { retired: j.retired, handovers: Array.isArray(j.handovers) ? j.handovers : [] }; } catch { /* ignore */ }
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
