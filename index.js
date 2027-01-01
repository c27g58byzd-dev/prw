/**
 * DSH PRW bundle host entry.
 * - presets / skills are declared in cordis.patch.yml
 * - this Host half serves the sidebar API (consent gate, project progress, evidence pool, message board,
 *   auto-advance/watchdog, auto-feedback upload) and the PRW role runtime.
 */
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { listTaskProjects, readTaskProject, appendTaskLog, setFreePrw, writeReviewRules } from "./lib/prw-progress-api.mjs";
import { isTimeoutFailure, createResumeLimiter, autoResumePrompt, isPrwAutoResumeAgent } from "./lib/prw-auto-resume.mjs";
import {
  peakHoursPath, readPeakState, evaluatePeak, evaluatePeakGate, resolveAgentRoute, setPeakAuto, recordPeakChoice,
  consumePeakChoice, viewPeakStatus, PEAK_CHOICES,
} from "./lib/prw-peak-hours.mjs";
import { createRoleIdentityStore, defaultRoleIdentityFile } from "./lib/prw-role-identity.mjs";
import { ROLE_TABLE } from "./lib/prw-role-table.mjs";
import { installRoleRuntime, roleOfAgent } from "./lib/prw-role-runtime.mjs";
import { installRoleToolkit } from "./lib/prw-delegate-tool.mjs";
import { getSharedModelSelection, allowedRoutesFromCtx, isRouteAllowed, normalizeRoute, resolveLiveRoot, modelsView, MODEL_ROLES } from "./lib/prw-model-selection.mjs";
import { createFreePrwController, getSharedFreePrw, setSharedFreePrw, FREE_ROLES } from "./lib/prw-free-prw.mjs";
import { createDynamicProviderResolver, createLlmStreamProbe } from "./lib/prw-free-dynamic.mjs";
import { installRouteObserver } from "./lib/prw-route-observer.mjs";
import { loadProviderEnv, resolveCredential } from "./lib/prw-free-detector.mjs";
import { readLog } from "./lib/prw-progress.mjs";
import { resolveEvidence } from "./lib/prw-evidence.mjs";
import { BoardStore } from "./lib/prw-board.mjs";
import { defaultPrwHome, evaluateConsent, acceptConsent, declineConsent, consentView, consentIsAccepted } from "./lib/prw-consent.mjs";
import { classifyAgentError, AUTO_FEEDBACK_LABEL, GITHUB_REPO } from "./lib/prw-auto-feedback.mjs";
import { createFeedbackUploader } from "./lib/prw-feedback-upload.mjs";
import {
  autoAdvanceStatePath, watchdogLedgerPath, readAutoAdvanceState, readAutoAdvanceRuntime, readWatchdogLog, createAutoAdvanceController,
  handoverLegacyWatchdog, readBoundTasks, taskLastActivityMs, isPrwRootSessionAgent, safeTaskId,
} from "./lib/prw-auto-advance.mjs";
import { installIntakeGate } from "./lib/prw-intake-gate.mjs";
import { validateFeedbackInput } from "./lib/prw-feedback.mjs";
import { safeTaskId as safeRoundtableTaskId } from "./lib/prw-progress-api.mjs";
import { readSeatsConfig, applySeatAction, writeSeatsConfigAtomic, seatsView } from "./lib/prw-roundtable-seats.mjs";
import { readJsonFileCompat } from "./lib/prw-json-compat.mjs";
import { createPaidFallbackStore } from "./lib/prw-paid-fallback.mjs";
import { installContextHandoff, createHandoffHandlers, HANDOFF_DEFAULT_MAX_TITLE_BYTES } from "./lib/prw-context-handoff.mjs";

export const name = "dsh-prw";
// Needed by the preset-scope half (ctx.tools.register, ctx.subagents.startActivation). The host half
// still reaches webServer/agentPresets optionally through ctx.inject/ctx.get.
export const inject = ["tools", "subagents"];
export { installRoleRuntime };

const ROLE_PRESET_TOOLKIT = "preset-toolkit";
const FAILED_STAGE = /^(failed|error|aborted)$/i;
const FREE_ROLE_NAMES = Object.freeze({ pm: "PM", review: "Review", wh: "WH" });

function createPrwIdentityStore() {
  return createRoleIdentityStore({ file: defaultRoleIdentityFile(), validRoles: new Set([...ROLE_TABLE.keys()].filter((id) => id !== "lead")) });
}

function readPackageVersion(file) {
  try { const r = readJsonFileCompat(file); return r.ok && r.value && typeof r.value.version === "string" ? r.value.version : null; } catch { return null; }
}
const PLUGIN_VERSION = readPackageVersion(new URL("./package.json", import.meta.url));
const DSH_VERSION = process.env.DSH_INSTALL_DIR ? readPackageVersion(path.join(process.env.DSH_INSTALL_DIR, "package.json")) : null;

function sendJson(res, status, payload) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(payload));
}

function sameOrigin(req) {
  const origin = req.headers.origin;
  const host = req.headers.host;
  if (origin === undefined) return true;
  if (host === undefined) return false;
  try { return new URL(origin).host === host; } catch { return false; }
}

async function readJsonBody(req, maxBytes = 1 << 20) {
  const chunks = []; let size = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buf.length;
    if (size > maxBytes) { const e = new Error("request body too large"); e.expose = true; throw e; }
    chunks.push(buf);
  }
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function exposed(msg, code) { const e = new Error(msg); e.expose = true; if (code) e.code = code; return e; }
function withStatus(msg, statusCode) { const e = new Error(msg); e.expose = true; e.statusCode = statusCode; return e; }

export function apply(ctx, config = {}) {
  // Preset-scope half: the single PRW preset mounts dsh-prw with config.role=preset-toolkit.
  // It only registers the inherited `prw_delegate` tool for every Agent of that preset revision.
  if (config?.role === ROLE_PRESET_TOOLKIT) {
    try {
      // Resolve the shared controller dynamically: the Host half installs the real one; isolated QA may swap it before mount.
      const sharedFree = { resolveDispatch: (K, role) => getSharedFreePrw().resolveDispatch(K, role), noteSpawn: (K, info) => getSharedFreePrw().noteSpawn?.(K, info) };
      const sharedModelSelection = { get: (K) => getSharedModelSelection().get(K) };
      const toolkit = installRoleToolkit(ctx, { store: createPrwIdentityStore(), roleOf: roleOfAgent, logger: ctx.logger, modelSelection: sharedModelSelection, freePrw: sharedFree });
      ctx.effect?.(() => () => { try { toolkit.dispose(); } catch { /* ignore */ } });
    } catch (error) {
      try { ctx.logger?.warn?.(`[prw-role] preset toolkit failed: ${error?.message ?? error}`); } catch { /* ignore */ }
      throw error;
    }
    return;
  }

  const prwHome = config?.prwHome ? String(config.prwHome) : defaultPrwHome();
  const consentOk = () => { try { return consentIsAccepted(prwHome); } catch { return false; } };
  // QA/test seam only (production never sets it): resolve a child's PRW role for the free-route failure observer.
  const freeRoleOfAgent = typeof config?.roleOfAgentOverride === "function" ? config.roleOfAgentOverride : roleOfAgent;
  const ENV_INFO = {
    pluginVersion: PLUGIN_VERSION, dshVersion: DSH_VERSION, node: process.versions.node, electron: process.versions.electron ?? null,
    platform: process.platform, arch: process.arch, profile: process.env.DSH_PROFILE ?? null,
  };
  const getPid = () => { try { return ctx.get?.("workingDirectory"); } catch { return undefined; } };
  const workspaceOfAgent = (agent) => { try { const wd = getPid(); const v = wd?.get?.(agent?.session); return typeof v === "string" && v ? v : null; } catch { return null; } };
  const seenWorkspaces = new Set();
  const pickBoundTask = (ws, sessionId) => {
    if (!ws || !sessionId) return null;
    const list = readBoundTasks(ws, sessionId).sort((a, b) => taskLastActivityMs(b.dir) - taskLastActivityMs(a.dir));
    return list[0] || null;
  };

  // ---- background controllers (all gated by consent) ----
  const uploader = createFeedbackUploader({
    stateDir: prwHome, consentStateDir: prwHome, environment: ENV_INFO,
    fetchImpl: config?.fetchImpl, tokenProvider: config?.tokenProvider, now: config?.now,
    setTimeoutFn: config?.setTimeoutFn, clearTimeoutFn: config?.clearTimeoutFn,
    requestTimeoutMs: config?.requestTimeoutMs, log: (m) => { try { ctx.logger?.warn?.(String(m)); } catch { /* ignore */ } },
  });
  try { if (typeof config?.onUploaderCreated === "function") config.onUploaderCreated(uploader); } catch { /* test hook only */ }
  let autoResumeHandle = null;
  const autoAdvance = createAutoAdvanceController({
    ctx, stateFile: autoAdvanceStatePath(prwHome), isAllowed: consentOk,
    now: config?.now, setIntervalFn: config?.setIntervalFn, clearIntervalFn: config?.clearIntervalFn,
    peakRouteOf: (agent) => peakRouteFor(agent),
    onWatchdogInjected: (info) => { try { autoResumeHandle?.cancelPendingForRoot?.(info?.sessionId); } catch { /* ignore */ } },
    onWatchdogAnomaly: (a) => {
      try {
        const task = readBoundTasks(a.workspaceDir, a.sessionId).find(t => t.id === a.taskId);
        uploader.submitAuto({ module: "watchdog", kind: "watchdog-anomaly" }, { workspaceDir: a.workspaceDir, projectId: a.taskId, status: task?.status, logs: task ? readLog(task.dir).slice(-20) : [] }).catch(() => {});
      } catch { /* feedback must never break the watchdog */ }
    },
  });
  const intakeGate = installIntakeGate(ctx, { isAllowed: consentOk });
  autoResumeHandle = installAutoResume(ctx, {
    stateFile: autoAdvanceStatePath(prwHome), isAllowed: consentOk, now: config?.now, prwHome,
    peakRouteOf: (agent) => peakRouteFor(agent),
    setTimeoutFn: config?.setTimeoutFn, clearTimeoutFn: config?.clearTimeoutFn,
  });

  // Error observer: ALL presets / ALL agents (independent from auto-advance). Only consent + auto-upload gate it.
  const errorObserver = ctx.on("agent/error", (payload) => {
    try {
      const agent = payload?.agent; if (!agent) return;
      if (!consentOk()) return;
      const cls = classifyAgentError(payload?.error);
      if (cls.errorClass === "aborted") return;
      // Paid-fallback trigger (merged into this existing listener; listener count stays unchanged):
      // a verified FREE route for a PRW child role failed (429/timeout/403/server/network, non-tool error).
      try {
        if (freePrw && cls.errorClass !== "aborted") {
          const modelRole = FREE_ROLE_NAMES[freeRoleOfAgent(agent)] || null;
          let rootAgent = null;
          try { rootAgent = ctx.subagents?.rootOf?.(agent) ?? ctx.get?.("subagents")?.rootOf?.(agent) ?? null; } catch { rootAgent = null; }
          const rootId = rootAgent && typeof rootAgent.id === "string" ? rootAgent.id : null;
          if (rootId && modelRole) {
            let child = null;
            try { child = (freeObserver.snapshot(rootId).children?.[modelRole] ?? []).find(c => c && c.agentId === agent.id) ?? null; } catch { child = null; }
            let route = null;
            let source = null;
            const assigned = child?.assigned;
            if (assigned && typeof assigned.provider === "string" && typeof assigned.model === "string" && assigned.provider && assigned.model) {
              route = { provider: assigned.provider, model: assigned.model };
              if (typeof assigned.source === "string") source = assigned.source;
            }
            else if (child?.route && typeof child.route.provider === "string" && typeof child.route.model === "string" && child.route.provider && child.route.model) route = { provider: child.route.provider, model: child.route.model };
            else { try { const cur = agent?.model?.current?.(); if (cur && typeof cur.provider === "string" && typeof cur.model === "string" && cur.provider && cur.model) route = { provider: cur.provider, model: cur.model }; } catch { /* ignore */ } }
            freePrw.onChildFailure?.({ rootId, role: modelRole, route, source, childId: agent.id, errorClass: cls.errorClass, httpStatus: cls.httpStatus, toolError: cls.toolError });
          }
        }
      } catch { /* free failure observer must never break the agent loop */ }
      const ws = workspaceOfAgent(agent);
      if (ws) seenWorkspaces.add(ws);
      const sid = agent?.session?.header?.id || agent?.id;
      const bound = pickBoundTask(ws, sid);
      const isPrw = isPrwAutoResumeAgent(agent, ctx);
      const module = cls.errorClass === "timeout" && isPrw ? "auto-resume" : "agent-error";
      const kind = cls.errorClass === "timeout" ? "timeout" : "agent-error";
      uploader.submitAuto({ module, kind, errorClass: cls.errorClass, httpStatus: cls.httpStatus, toolError: cls.toolError }, {
        workspaceDir: ws, projectId: bound?.id, status: bound?.status, logs: bound ? readLog(bound.dir).slice(-20) : [],
      }).catch(() => {});
    } catch { /* observer must never throw into the agent loop */ }
  });

  // Track workspaces seen via agent creation so the task-failure watcher can scan them without browser polling.
  const workspaceObserver = ctx.on("agent/created", (payload) => {
    try { if (!consentOk()) return; const ws = workspaceOfAgent(payload?.agent); if (ws) seenWorkspaces.add(ws); } catch { /* ignore */ }
  });

  // Independent low-frequency task-failure sampler (works even when auto-advance is off and no UI polls).
  let taskTimer = null;
  function scanTaskFailures() {
    if (!consentOk() || uploader.getEnabled() !== true) return 0;
    let n = 0;
    for (const ws of [...seenWorkspaces]) {
      let ents = [];
      try { ents = fs.readdirSync(path.join(ws, ".dsh", "tasks"), { withFileTypes: true }); } catch { continue; }
      for (const ent of ents) {
        if (!ent.isDirectory() || !safeTaskId(ent.name)) continue;
        const dir = path.join(ws, ".dsh", "tasks", ent.name);
        try {
          const r = readJsonFileCompat(path.join(dir, "status.json"));
          if (!r.ok) continue;
          const status = r.value;
          if (!status || typeof status !== "object" || Array.isArray(status)) continue;
          if (typeof status.watchSessionId !== "string" || !status.watchSessionId) continue;
          const failed = status.failed === true || FAILED_STAGE.test(String(status.stage ?? ""));
          if (!failed) continue;
          n++;
          uploader.submitAuto({ module: "task", kind: "task-failed" }, { workspaceDir: ws, projectId: ent.name, status, logs: readLog(dir).slice(-20) }).catch(() => {});
        } catch { /* skip malformed */ }
      }
    }
    return n;
  }
  const taskScanInterval = Number.isFinite(config?.taskScanIntervalMs) ? config.taskScanIntervalMs : 60000;
  function startTaskWatcher() { if (taskTimer !== null) return; if (!consentOk() || uploader.getEnabled() !== true) return; taskTimer = (config?.setIntervalFn ?? setInterval)(() => { try { scanTaskFailures(); } catch { /* ignore */ } }, taskScanInterval); taskTimer?.unref?.(); }
  function stopTaskWatcher() { if (taskTimer !== null) { try { (config?.clearIntervalFn ?? clearInterval)(taskTimer); } catch { /* ignore */ } taskTimer = null; } }
  function syncBackground() {
    const ok = consentOk();
    if (ok) {
      autoAdvance.start();
      if (uploader.getEnabled() === true) { startTaskWatcher(); uploader.resume().catch(() => {}); } else stopTaskWatcher();
    } else { autoAdvance.stop(); stopTaskWatcher(); try { uploader.pauseTimers(); } catch { /* ignore */ } }
  }

  const roleRuntime = installRoleRuntime(ctx, {
    store: createPrwIdentityStore(),
    faults: Array.isArray(config?.roleFaults) ? config.roleFaults : [],
    logger: ctx.logger,
  });
  // ---- P2 free PRW controller + real route observer (zero network/timers until the user enables free PRW) ----
  let freePrw = null;
  let hostCtxRef = null;
  const freeObserver = installRouteObserver(ctx, {
    roleOf: roleOfAgent,
    onObservation: (info, prev) => { try { freePrw?.onObserved?.(info, prev); } catch { /* ignore */ } },
    onDisposed: (info) => { try { freePrw?.onChildDisposed?.(info); } catch { /* ignore */ } },
    logger: ctx.logger,
  });
  // Read-only Lead route resolver used by the paid-fallback first snapshot (observer first, then model.current()).
  const rootAgentOf = (rootId) => { try { return (hostCtxRef ?? ctx).get?.("agents")?.get?.(rootId) ?? ctx.get?.("agents")?.get?.(rootId) ?? null; } catch { return null; } };
  const leadRouteForRoot = (rootId, rootAgent = null) => {
    let o = null;
    try { o = freeObserver.leadRoute(rootId); } catch { o = null; }
    if (o?.route && typeof o.route.provider === "string" && typeof o.route.model === "string" && o.route.provider && o.route.model) return o;
    try {
      const cur = (rootAgent ?? rootAgentOf(rootId))?.model?.current?.();
      if (cur && typeof cur.provider === "string" && typeof cur.model === "string" && cur.provider && cur.model) return { route: { provider: cur.provider, model: cur.model }, at: null, source: "model.current" };
    } catch { /* ignore */ }
    return o && typeof o === "object" ? o : { route: null, at: null, source: null };
  };
  // Read-only peak/valley route resolver: same sources as leadRouteForRoot (observer snapshot first, then model.current()).
  // Unknown route returns null => callers treat it as non-peak and never false-pause.
  const peakRouteFor = (agent) => {
    let rootId = null; let rootAgent = null;
    try {
      rootAgent = ctx.subagents?.rootOf?.(agent) ?? ctx.get?.("subagents")?.rootOf?.(agent) ?? null;
      rootId = rootAgent && typeof rootAgent.id === "string" ? rootAgent.id : null;
    } catch { rootId = null; }
    try {
      if (rootId && agent?.id) {
        const snap = freeObserver.snapshot(rootId);
        if (agent.id === rootId) {
          const lr = snap?.lead?.route;
          if (lr && typeof lr.provider === "string" && lr.provider && typeof lr.model === "string" && lr.model) return { provider: lr.provider, model: lr.model };
        } else {
          for (const role of ["PM", "Review", "WH"]) {
            const child = (snap?.children?.[role] ?? []).find(c => c && c.agentId === agent.id);
            if (child?.assigned && typeof child.assigned.provider === "string" && child.assigned.provider && typeof child.assigned.model === "string" && child.assigned.model) return { provider: child.assigned.provider, model: child.assigned.model };
            if (child?.route && typeof child.route.provider === "string" && child.route.provider && typeof child.route.model === "string" && child.route.model) return { provider: child.route.provider, model: child.route.model };
          }
        }
      }
    } catch { /* fall through to model.current() */ }
    try { return resolveAgentRoute(agent); } catch { return null; }
  };
  // Context handoff ("上下文搬家"): auto-migrate PRW root sessions at safe boundaries when pressure reaches threshold.
  // Listens only to agent/turn-stopping + agent/status; keeps the existing listener counts for error/disposed/created/pre-step.
  let contextHandoff = null;
  try {
    const handoffMaxTitleBytes = Number.isInteger(config?.handoffMaxTitleBytes) && config.handoffMaxTitleBytes > 0 ? config.handoffMaxTitleBytes : HANDOFF_DEFAULT_MAX_TITLE_BYTES;
    contextHandoff = installContextHandoff(ctx, {
      prwHome,
      now: () => { try { return typeof config?.now === "function" ? config.now() : Date.now(); } catch { return Date.now(); } },
      isAllowed: consentOk,
      log: (m) => { try { ctx.logger?.warn?.(String(m)); } catch { /* ignore */ } },
      dshHome: config?.dshHome,
      homeDir: config?.homeDir,
      projcacheDir: config?.projcacheDir,
      maxTitleBytes: handoffMaxTitleBytes,
      credentialHints: config?.handoffCredentialHints ?? config?.credentialHints,
      routeOf: (agent) => {
        try {
          const rootId = agent?.session?.header?.id ?? agent?.id ?? null;
          const lead = leadRouteForRoot(rootId, agent);
          if (lead?.route && lead.route.provider && lead.route.model) return { provider: lead.route.provider, model: lead.route.model };
        } catch { /* ignore */ }
        try {
          const r = peakRouteFor(agent);
          if (r && r.provider && r.model) return { provider: r.provider, model: r.model };
        } catch { /* ignore */ }
        return null;
      },
    });
  } catch (error) {
    try { ctx.logger?.warn?.(`[prw-handoff] install failed: ${error?.message ?? error}`); } catch { /* ignore */ }
    contextHandoff = null;
  }
  // Paid fallback is bound to the resolved PRW home (config.prwHome ?? defaultPrwHome), never a dangling module default.
  const paidFallbackFile = config?.paidFallbackFile ? String(config.paidFallbackFile) : path.join(prwHome, "paid-fallback.json");
  const paidFallback = createPaidFallbackStore({
    file: paidFallbackFile,
    now: config?.now,
    getCurrentRoute: (rootId) => {
      if (typeof config?.paidFallbackInitialRoute === "function") { try { return config.paidFallbackInitialRoute(rootId); } catch { return null; } }
      if (config?.paidFallbackInitialRoute && typeof config.paidFallbackInitialRoute === "object") return config.paidFallbackInitialRoute;
      return leadRouteForRoot(rootId)?.route ?? null;
    },
  });
  const freeAllowedFn = () => {
    try {
      const a = allowedRoutesFromCtx(hostCtxRef ?? ctx);
      if (a.status === "unavailable") return allowedRoutesFromCtx(ctx);
      return a;
    } catch { return { status: "unavailable", routes: [] }; }
  };
  const rootWorkspaces = new Map();
  const persistFreeFlag = (rootId, enabled) => {
    try {
      const rec = rootWorkspaces.get(rootId);
      if (rec && rec.workspace && rec.taskId) setFreePrw(rec.workspace, rec.taskId, enabled === true);
    } catch { /* status mirror only; the in-memory plan is authoritative */ }
  };
  // Dynamic (plugin-registered) providers via DSH ctx.llm (read-only listProviders/listModels + stream probe).
  // Resolved lazily on every detection so providers registered later are discovered; failures degrade to static only.
  const dshLlmOf = () => {
    for (const c of [hostCtxRef, ctx]) {
      try {
        const svc = c?.llm ?? c?.get?.("llm") ?? null;
        if (svc && typeof svc.listProviders === "function") return svc;
      } catch { /* service not available on this context */ }
    }
    return null;
  };
  const dynamicProviderResolver = createDynamicProviderResolver({
    getLlm: dshLlmOf,
    dshHome: config?.dshHome ?? process.env.DSH_HOME ?? "",
    fsImpl: fs,
    now: () => { try { return typeof config?.now === "function" ? config.now() : Date.now(); } catch { return Date.now(); } },
  });
  const dynamicProviderEnv = async ({ staticEnv } = {}) => {
    try { return await dynamicProviderResolver.resolve(staticEnv); }
    catch {
      return {
        ...(staticEnv && typeof staticEnv === "object" ? staticEnv : { ok: false, providers: {}, error: "provider_env_unavailable" }),
        dynamic: { status: "dynamic_unavailable", discovered: [], errors: [{ stage: "resolve", error: "resolve_failed" }] },
      };
    }
  };
  const dynamicStreamProbe = async (args) => {
    try {
      const probe = createLlmStreamProbe(dshLlmOf());
      if (!probe) return { ok: false, status: 0, error: "dynamic_probe_unavailable" };
      return await probe(args);
    } catch { return { ok: false, status: 0, error: "provider_error" }; }
  };
  freePrw = createFreePrwController({
    observer: freeObserver, allowedFn: freeAllowedFn,
    modelSelection: getSharedModelSelection(),
    paidFallback,
    getDynamicProviderEnv: dynamicProviderEnv, dynamicProbe: dynamicStreamProbe,
    fetchImpl: config?.fetchImpl, now: config?.now,
    setIntervalFn: config?.setIntervalFn, clearIntervalFn: config?.clearIntervalFn,
    fastIntervalMs: config?.fastWatchIntervalMs, cooldownMs: config?.freeCooldownMs,
    providerEnv: config?.freeProviderEnv ?? null, providers: config?.providers ?? null,
    credentials: config?.credentials ?? null, env: config?.env ?? undefined, dshHome: config?.dshHome,
    // Live getProviderEnv callback: on every enable/revalidate the controller clears envCache and re-reads
    // the real-time provider source so newly added providers are discovered without restarting the plugin.
    // Priority: profile YAML (llm-pi-ai.config.providers) → config.freeProviderEnv / config.providers / process.env
    // (the latter handled by the detector's existing providerEnv fallback). Credentials are resolved from env/refs
    // and never logged; only cfg/apiKeyEnv/baseURL/models are exposed in provider metadata.
    getProviderEnv: (() => {
      const dshHome = config?.dshHome;
      const profile = process.env.DSH_PROFILE || "desktop";
      return () => {
        try {
          const loaded = loadProviderEnv({ dshHome, profile, fsImpl: fs });
          if (loaded.ok && loaded.providers && Object.keys(loaded.providers).length) {
            const env = process.env;
            const refs = loaded.refs ?? {};
            const providers = {};
            for (const [name, cc] of Object.entries(loaded.providers)) {
              const cfg = { apiKeyEnv: cc.apiKeyEnv, baseURL: cc.baseURL, models: cc.models };
              const credential = resolveCredential(cc.apiKeyEnv ?? "", { env, refs });
              providers[name] = { cfg, credential };
            }
            return { ok: true, providers, error: null };
          }
        } catch { /* fall through to config/env fallback */ }
        // Return null so the detector falls back to its existing providerEnv resolution (config/providerEnv/env).
        return null;
      };
    })(),
    snapshotDir: config?.snapshotDir ?? path.join(prwHome, "free-prw", "snapshots"),
    timeoutMs: config?.detectTimeoutMs, smokeTimeoutMs: config?.smokeTimeoutMs,
    maxCandidates: config?.maxCandidates, maxVerified: config?.maxVerified, maxProbes: config?.maxProbes,
    detector: config?.freeDetector,
    onLog: (rootId, entry) => {
      try {
        const ev = entry?.event;
        if (!["paid_fallback_dispatch", "paid_fallback_enabled", "paid_fallback_failed", "free_route_failed"].includes(ev)) return;
        const d = entry?.detail ?? {};
        const clean = (v) => String(v ?? "").replace(/[\u0000-\u001f]/g, " ").slice(0, 120);
        const tag = String(ev).startsWith("paid_fallback") ? "付费兜底（可能收费）" : "免费路由失败";
        ctx.logger?.warn?.(`[prw-free] ${tag} event=${clean(ev)} root=${clean(rootId)} role=${clean(d.role)} route=${clean(d.provider)}/${clean(d.model)} code=${clean(d.code ?? d.errorClass ?? "")}`);
      } catch { /* log sink must never break state changes */ }
    },
    onStateChange: (rootId, ev) => { if (ev) persistFreeFlag(rootId, ev.enabled === true); },
  });
  setSharedFreePrw(freePrw);
  ctx.effect?.(() => () => {
    try { roleRuntime.dispose(); } catch { /* ignore */ }
    try { autoAdvance.dispose(); } catch { /* ignore */ }
    try { contextHandoff?.dispose(); } catch { /* ignore */ }
    try { intakeGate.dispose(); } catch { /* ignore */ }
    try { uploader.dispose(); } catch { /* ignore */ }
    try { freePrw.dispose(); } catch { /* ignore */ }
    try { freeObserver.dispose(); } catch { /* ignore */ }
    try { taskTimer !== null && (config?.clearIntervalFn ?? clearInterval)(taskTimer); } catch { /* ignore */ }
    for (const off of [errorObserver, workspaceObserver, autoResumeHandle?.dispose]) { try { if (typeof off === "function") off(); } catch { /* ignore */ } }
  });
  syncBackground();

  if (config?.roleDebug === true) {
    globalThis.__prwRoleRuntimeDebug = { snapshot: () => roleRuntime.audit.slice(), roleOfAgent };
  }

  ctx.inject(["webServer"], (hostCtx) => {
    const server = hostCtx.webServer;
    hostCtxRef = hostCtx;
    const leadRouteOf = (live) => leadRouteForRoot(live.rootId, live.root ?? null);
    const freeViews = (live) => ({ free: freePrw.view(live.rootId), lead: leadRouteOf(live) });
    const disposers = [];
    // Legacy compatibility helper (keeps falling back; never used as the security premise for new routes).
    const workspaceDirFor = (sessionId) => {
      const wd = hostCtx.get?.("workingDirectory");
      if (sessionId) {
        const session = hostCtx.get?.("sessions")?.get?.(sessionId);
        if (session && wd?.get) return wd.get(session);
      }
      return wd?.defaultDirectory ?? process.cwd();
    };
    // STRICT session-bound workspace resolution for new routes: explicit valid sessionId + working dir, never fallback.
    const strictWorkspaceFor = (sessionId) => {
      if (typeof sessionId !== "string" || !sessionId) return null;
      try {
        const sessions = hostCtx.get?.("sessions");
        const session = sessions?.get?.(sessionId);
        if (!session) return null;
        const wd = hostCtx.get?.("workingDirectory");
        const dir = typeof wd?.get === "function" ? wd.get(session) : null;
        return typeof dir === "string" && dir ? dir : null;
      } catch { return null; }
    };
    const guard = (req, res) => {
      if (!sameOrigin(req)) { sendJson(res, 403, { ok: false, error: "untrusted origin" }); return false; }
      return true;
    };
    // One webServer registration per path; GET/POST handlers are multiplexed by req.method
    // (avoids double-registering the same exact path with the host router).
    const routeDefs = new Map();
    const route = (routePath, method, fn, { skipConsent = false } = {}) => {
      let def = routeDefs.get(routePath);
      if (!def) {
        def = { methods: new Map(), skipConsent };
        routeDefs.set(routePath, def);
        disposers.push(server.register({
          kind: "exact", path: routePath,
          handler: async (req, res) => {
            try {
              const handler = def.methods.get(req.method);
              if (!handler) { res.writeHead(405, { allow: [...def.methods.keys()].join(", ") }); res.end(); return; }
              if (!guard(req, res)) return;
              if (!def.skipConsent && !consentOk()) { sendJson(res, 403, { ok: false, code: "consent_required", error: "consent required", consent: evaluateConsent({ stateDir: prwHome }).status }); return; }
              const rawBody = req.method === "POST" ? await readJsonBody(req) : {};
              const body = (rawBody && typeof rawBody === "object" && !Array.isArray(rawBody)) ? rawBody : {};
              const url = new URL(req.url ?? "/", "http://prw.local");
              const result = await handler(body, url, req);
              sendJson(res, 200, result);
            } catch (err) {
              const userError = err?.expose === true || err instanceof SyntaxError;
              const status = Number(err?.statusCode) || (userError ? 400 : 500);
              const message = err instanceof Error ? err.message : String(err);
              if (!userError && status >= 500) {
                try { uploader.submitAuto({ module: "host-route", kind: "host-error", hostErrorName: err instanceof Error ? err.name : "Error" }).catch(() => {}); } catch { /* ignore */ }
                sendJson(res, 500, { ok: false, error: "internal error" });
              } else sendJson(res, status, { ok: false, error: message, ...(typeof err?.code === "string" && err.code ? { code: err.code } : {}) });
            }
          },
        }));
      }
      if (skipConsent) def.skipConsent = true;
      def.methods.set(method, fn);
    };
    // Deduped, sanitized compatibility warnings (logger outlet; API also returns the same warnings).
    const compatWarned = new Set();
    const warnCompat = (where, id, warnings) => {
      if (!Array.isArray(warnings) || !warnings.length) return;
      const key = where + "|" + id + "|" + warnings.join("\u0001");
      if (compatWarned.has(key)) return;
      if (compatWarned.size > 1000) compatWarned.clear();
      compatWarned.add(key);
      try { ctx.logger?.warn?.(`[prw-compat] ${where} ${String(id).slice(0, 120)}: ${warnings.join("；").slice(0, 600)}`); } catch { /* ignore */ }
    };

    // ---- static UI font (Noto Sans SC, SIL OFL 1.1; assets/fonts/OFL.txt) ----
    // Public read-only asset served from the plugin package (resolved relative to this module, never the CWD):
    // no consent gate, no body parsing, no API/store logic, no caller-supplied path (no traversal surface).
    // GET/HEAD only; 404 when the asset is missing; immutable long cache (content-addressed by the bundled file name).
    const FONT_ROUTE = "/api/prw-progress/fonts/noto-sans-sc.woff2";
    const FONT_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), "assets", "fonts", "NotoSansSC-VF.woff2");
    try {
      disposers.push(server.register({
        kind: "exact", path: FONT_ROUTE,
        handler: async (req, res) => {
          try {
            if (req.method !== "GET" && req.method !== "HEAD") { res.writeHead(405, { allow: "GET, HEAD" }); res.end(); return; }
            if (!guard(req, res)) return;
            let data;
            try { data = fs.readFileSync(FONT_FILE); }
            catch { res.writeHead(404, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" }); res.end("not found"); return; }
            res.writeHead(200, { "content-type": "font/woff2", "cache-control": "public, max-age=31536000, immutable", "content-length": String(data.length) });
            if (req.method === "HEAD") res.end(); else res.end(data);
          } catch {
            try { res.writeHead(500, { "content-type": "text/plain; charset=utf-8" }); res.end("error"); } catch { /* ignore */ }
          }
        },
      }));
    } catch { /* font registration failure must never break the other routes */ }

    // ---- consent gate (only routes exempt from the gate) ----
    route("/api/prw-progress/consent", "GET", async () => ({ ok: true, ...consentView(prwHome) }), { skipConsent: true });
    route("/api/prw-progress/consent", "POST", async (body) => {
      if (body.action === "accept") acceptConsent({ stateDir: prwHome, version: body.version, hash: body.hash, checkbox: body.checkbox, now: config?.now ? new Date(config.now()) : new Date() });
      else if (body.action === "decline") declineConsent({ stateDir: prwHome, now: config?.now ? new Date(config.now()) : new Date() });
      else throw exposed("action must be accept or decline");
      syncBackground();
      return { ok: true, ...consentView(prwHome) };
    }, { skipConsent: true });

    // ---- legacy routes (kept compatible; now behind the consent gate) ----
    route("/api/prw-progress/tasks", "GET", async (_body, url) => {
      const sessionId = url.searchParams.get("sessionId") ?? "";
      const workspace = workspaceDirFor(sessionId);
      const tasks = listTaskProjects(workspace);
      for (const t of tasks) warnCompat("tasks", t.id, t.warnings);
      return { ok: true, workspace, tasks };
    });
    route("/api/prw-progress/task", "GET", async (_body, url) => {
      const id = url.searchParams.get("id") ?? "";
      const ws = workspaceDirFor(url.searchParams.get("sessionId") ?? "");
      const p = readTaskProject(ws, id);
      warnCompat("task", p.id, p.warnings);
      if (p.status.failed === true || FAILED_STAGE.test(String(p.status.stage ?? ""))) {
        uploader.submitAuto({ module: "task", kind: "task-failed" }, { workspaceDir: ws, projectId: id, status: p.status, logs: p.log.slice(-20) }).catch(() => {});
      }
      return { ok: true, id: p.id, status: p.status, log: p.log.slice(-200), reviewRules: p.reviewRules ?? "", execution: p.execution ?? null, executionView: p.executionView ?? null, warnings: p.warnings ?? [], degraded: p.degraded === true, watchdogLog: readWatchdogLog(prwHome, 200).filter(e => e.taskId === id).slice(-50) };
    });
    route("/api/prw-progress/log", "POST", async (body) => ({
      ok: true, entry: appendTaskLog(workspaceDirFor(String(body.sessionId ?? "")), String(body.id ?? ""), body),
    }));
    const freeScope = (sessionId) => {
      const ws = strictWorkspaceFor(sessionId);
      if (!ws) throw withStatus("invalid or unknown session", 403);
      const live = resolveLiveRoot(hostCtx, sessionId);
      if (!live.ok) { const e = withStatus("live PRW root session not found", 403); e.code = "free_prw_scope_unavailable"; throw e; }
      return { ws, live };
    };
    const freeRequireRoot = (sessionId) => {
      const { ws, live } = freeScope(sessionId);
      if (live.isChild || live.rootId !== sessionId) { const e = withStatus("only the live PRW root session can change free PRW", 403); e.code = "free_prw_scope_unavailable"; throw e; }
      return { ws, live };
    };
    const persistFlag = (ws, sessionId, id, enabled) => {
      if (typeof id !== "string" || !safeTaskId(id)) return null;
      try { return setFreePrw(ws, id, enabled === true); } catch { return null; }
    };
    route("/api/prw-progress/free-prw", "GET", async (_body, url) => {
      const sessionId = url.searchParams.get("sessionId") ?? "";
      const { live } = freeScope(sessionId);
      const v = freePrw.view(live.rootId);
      return { ...v, writable: live.isChild !== true, lead: leadRouteOf(live) };
    });
    route("/api/prw-progress/free-prw", "POST", async (body) => {
      const sessionId = typeof body.sessionId === "string" ? body.sessionId : "";
      const { ws, live } = freeRequireRoot(sessionId);
      // Only documented fields are read; client-supplied scope fields (rootId/projectId/watchSessionId/...) are ignored.
      const id = typeof body.id === "string" && safeTaskId(body.id) ? body.id : null;
      const action = typeof body.action === "string" ? body.action : null;
      if (action === "disable" || body.enabled === false) {
        const out = freePrw.disable(live.rootId);
        persistFlag(ws, sessionId, id, false);
        return { ...out, writable: true, lead: leadRouteOf(live) };
      }
      if (action === "cancel") {
        const out = freePrw.cancel(live.rootId);
        persistFlag(ws, sessionId, id, false);
        return { ...out, writable: true, lead: leadRouteOf(live) };
      }
      if (action === "revalidate") {
        const role = typeof body.role === "string" && FREE_ROLES.includes(body.role) ? body.role : null;
        if (body.role !== undefined && body.role !== null && !role) throw exposed("role must be PM, Review or WH");
        const out = freePrw.revalidate(live.rootId, { role });
        return { ...out, writable: true, lead: leadRouteOf(live) };
      }
      if (body.enabled !== true) throw exposed("enabled must be boolean, or action disable/cancel/revalidate");
      rootWorkspaces.set(live.rootId, { workspace: ws, taskId: id });
      // Never leave a stale/legacy true flag showing while detection is still unverified.
      persistFlag(ws, sessionId, id, false);
      const out = freePrw.enable(live.rootId, { taskId: id });
      return { ...out, writable: true, lead: leadRouteOf(live) };
    });
    // ---- peak/valley hours: live PRW root can change auto/choice; child read-only; daily/non-PRW/unknown refused ----
    const peakNowMs = () => { try { return typeof config?.now === "function" ? config.now() : Date.now(); } catch { return Date.now(); } };
    const peakScope = (sessionId) => {
      const ws = strictWorkspaceFor(sessionId);
      if (!ws) throw withStatus("invalid or unknown session", 403);
      const live = resolveLiveRoot(hostCtx, sessionId);
      if (!live.ok) { const e = withStatus("live PRW root session not found", 403); e.code = "peak_scope_unavailable"; throw e; }
      return { ws, live };
    };
    const peakRequireRoot = (sessionId) => {
      const { ws, live } = peakScope(sessionId);
      if (live.isChild || live.rootId !== sessionId) { const e = withStatus("only the live PRW root session can change peak hours", 403); e.code = "peak_scope_unavailable"; throw e; }
      return { ws, live };
    };
    const peakRouteOfLive = (live) => {
      try { const o = leadRouteForRoot(live.rootId, live.root ?? null); if (o?.route && o.route.provider && o.route.model) return o.route; } catch { /* ignore */ }
      try { const r = peakRouteFor(live.root ?? rootAgentOf(live.rootId)); if (r?.provider && r?.model) return r; } catch { /* ignore */ }
      return null;
    };
    const peakViewFor = (live) => {
      const route = peakRouteOfLive(live);
      return {
        ok: true,
        ...viewPeakStatus({ prwHome, now: new Date(peakNowMs()), provider: route?.provider ?? null, model: route?.model ?? null, rootId: live.rootId }),
        writable: live.isChild !== true,
        rootId: live.rootId,
      };
    };
    route("/api/prw-progress/peak", "GET", async (_body, url) => {
      const sessionId = url.searchParams.get("sessionId") ?? "";
      const { live } = peakScope(sessionId);
      return peakViewFor(live);
    });
    route("/api/prw-progress/peak", "POST", async (body) => {
      const sessionId = typeof body.sessionId === "string" ? body.sessionId : "";
      const { live } = peakRequireRoot(sessionId);
      const action = typeof body.action === "string" ? body.action : "";
      const now = peakNowMs();
      if (action === "set-auto") {
        if (typeof body.auto !== "boolean") throw exposed("auto must be boolean");
        // Profile-level global switch (peak-hours.json auto); sessionId only scopes write authorization here.
        setPeakAuto(prwHome, body.auto, { now });
        return peakViewFor(live);
      }
      if (action === "choice") {
        const choice = typeof body.choice === "string" ? body.choice : "";
        if (!PEAK_CHOICES.includes(choice)) throw exposed("choice must be continue_once, continue_window or pause");
        const state = readPeakState(prwHome);
        if (state.status === "corrupt" || state.status === "unreadable") {
          const e = new Error("peak-hours.json 损坏或无法读取，已回退默认配置；为避免覆盖损坏文件，本次未写入。请修复或删除后重试。");
          e.expose = true; e.code = "peak_hours_corrupt"; e.statusCode = 409; throw e;
        }
        const route = peakRouteOfLive(live);
        const ev = evaluatePeak(new Date(now), route?.provider ?? null, route?.model ?? null, state.config);
        if (!ev.isPeak || !ev.windowKey) { const e = exposed("当前不在该会话模型的峰值时段，无法记录本时段选择", "peak_not_in_window"); e.statusCode = 400; throw e; }
        recordPeakChoice(prwHome, live.rootId, choice, ev.windowKey, { now });
        try { autoResumeHandle?.recheck?.(); } catch { /* ignore */ }
        return peakViewFor(live);
      }
      throw exposed("action must be set-auto or choice");
    });
    // ---- context handoff: read view for live PRW root/child; settings + manual migration only for the live PRW root ----
    const handoffApi = createHandoffHandlers({ hostCtx, prwHome, controller: contextHandoff, now: peakNowMs });
    route("/api/prw-progress/handoff", "GET", async (_body, url) => handoffApi.getView(url.searchParams.get("sessionId") ?? ""));
    route("/api/prw-progress/handoff", "POST", async (body) => handoffApi.post(body));
    route("/api/prw-progress/review-rules", "POST", async (body) => ({
      ok: true, reviewRules: writeReviewRules(workspaceDirFor(String(body.sessionId ?? "")), String(body.id ?? ""), body.rules),
    }));
    route("/api/prw-progress/feedback", "POST", async (body) => {
      const workspace = workspaceDirFor(String(body.sessionId ?? ""));
      if (body.consent !== true) throw exposed("请点击明确的提交按钮（consent:true）后再生成/上传反馈");
      const projectId = typeof body.projectId === "string" ? body.projectId : "";
      if (!projectId) throw exposed("请先选择项目后再提交反馈（固定三项需要绑定项目）");
      const submissionId = typeof body.submissionId === "string" ? body.submissionId : "";
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(submissionId)) throw exposed("submissionId must be a UUID v4 generated per submission");
      const ferrs = validateFeedbackInput({ type: body.type, title: body.title, description: body.description });
      if (ferrs.length) throw exposed(ferrs.join("; "));
      // v2: the ONLY outbound/local feedback representation is the sanitized DTO produced by the uploader.
      // No legacy GitHub prefill URL and no raw environment/UA/project fields are returned or rendered.
      const p = readTaskProject(workspace, projectId);
      const upload = await uploader.submitManual({
        submissionId, projectId, status: p.status, logs: p.log, workspaceDir: workspace,
        manual: { type: body.type, title: body.title, description: body.description, steps: body.steps, expected: body.expected, contact: body.contact },
      });
      let relFile = null;
      try { if (upload.draftFile) relFile = path.relative(workspace, upload.draftFile).replace(/\\/g, "/"); } catch { /* ignore */ }
      return { ok: true, submissionId, file: relFile, draftFile: upload.draftFile || null, markdown: upload.markdown || "", upload };
    });

    // ---- new consent-gated routes ----
    route("/api/prw-progress/evidence", "GET", async (_body, url) => {
      const ws = strictWorkspaceFor(url.searchParams.get("sessionId"));
      if (!ws) throw withStatus("invalid or unknown session", 403);
      const id = url.searchParams.get("id") ?? "";
      if (!safeTaskId(id)) throw exposed("invalid task id");
      readTaskProject(ws, id); // validates status.json exists & is valid
      return { ok: true, sessionId: url.searchParams.get("sessionId"), ...resolveEvidence({ workspaceDir: ws, taskId: id }) };
    });
    route("/api/prw-progress/board", "GET", async (_body, url) => {
      const ws = strictWorkspaceFor(url.searchParams.get("sessionId"));
      if (!ws) throw withStatus("invalid or unknown session", 403);
      const store = new BoardStore(ws);
      return { ok: true, scope: "workspace", ...store.read() };
    });
    route("/api/prw-progress/board", "POST", async (body) => {
      const ws = strictWorkspaceFor(body.sessionId);
      if (!ws) throw withStatus("invalid or unknown session", 403);
      const store = new BoardStore(ws);
      if (body.action === "status") return { ok: true, ...store.setStatus(body.id, body.status) };
      if (body.action === "post" || body.action === undefined) {
        const result = store.post({ kind: body.kind, text: body.text });
        return { ok: true, result, ...store.read() };
      }
      throw exposed("action must be post or status");
    });
    route("/api/prw-progress/models", "GET", async (_body, url) => {
      const sessionId = url.searchParams.get("sessionId") ?? "";
      const ws = strictWorkspaceFor(sessionId);
      if (!ws) throw withStatus("invalid or unknown session", 403);
      const live = resolveLiveRoot(hostCtx, sessionId);
      if (!live.ok) { const e = withStatus("live PRW root session not found", 403); e.code = "model_scope_unavailable"; throw e; }
      return modelsView(hostCtx, getSharedModelSelection(), live, freeViews(live));
    });
    route("/api/prw-progress/models", "POST", async (body) => {
      const sessionId = typeof body.sessionId === "string" ? body.sessionId : "";
      const ws = strictWorkspaceFor(sessionId);
      if (!ws) throw withStatus("invalid or unknown session", 403);
      const live = resolveLiveRoot(hostCtx, sessionId);
      if (!live.ok || live.isChild || live.rootId !== sessionId) { const e = withStatus("only the live PRW root session can change model pins", 403); e.code = "model_scope_unavailable"; throw e; }
      // Paid fallback setting (explicit user action only): live root scope + live allowedModels validation + persist.
      // Never changes PRW role pins, never marks anything verified-free, never writes Lead settings.
      if (body.action === "set-paid-fallback") {
        const p = normalizeRoute(body.route);
        if (!p) { const e = exposed('route must be {provider, model}', "model_route_invalid"); e.statusCode = 400; throw e; }
        if (!isRouteAllowed(p, allowedRoutesFromCtx(hostCtx))) { const e = exposed("paid fallback route is not in the live allowedModels list", "model_not_allowed"); e.statusCode = 400; throw e; }
        try { paidFallback.set(p); }
        catch (err) { const e = exposed(err?.message ?? "paid fallback state could not be saved", err?.code ?? "paid_fallback_write_failed"); e.statusCode = 500; throw e; }
        return modelsView(hostCtx, getSharedModelSelection(), live, freeViews(live));
      }
      const role = typeof body.role === "string" ? body.role : "";
      if (!MODEL_ROLES.includes(role)) { const e = exposed("role must be PM, Review or WH", "model_role_invalid"); e.statusCode = 400; throw e; }
      let pin = null;
      if (body.route !== "default" && body.route !== undefined && body.route !== null) {
        const p = normalizeRoute(body.route);
        if (!p) { const e = exposed('route must be "default" or {provider, model}', "model_route_invalid"); e.statusCode = 400; throw e; }
        if (!isRouteAllowed(p, allowedRoutesFromCtx(hostCtx))) { const e = exposed("model route is not in the live allowedModels list", "model_not_allowed"); e.statusCode = 400; throw e; }
        pin = p;
      }
      getSharedModelSelection().setPin(live.rootId, role, pin);
      freePrw.onPinChanged(live.rootId);
      return modelsView(hostCtx, getSharedModelSelection(), live, freeViews(live));
    });
    // ---- roundtable seats (task-scoped): live PRW root writes; child reads read-only; daily/non-PRW/unknown refused ----
    const seatsScopeError = (message) => { const e = withStatus(message, 403); e.code = "roundtable_seats_scope_unavailable"; return e; };
    const seatsTaskDir = (ws, id) => {
      if (!safeRoundtableTaskId(id)) { const e = exposed("task not found", "roundtable_seats_task_unavailable"); e.statusCode = 404; throw e; }
      const dir = path.join(ws, ".dsh", "tasks", id);
      let ok = false;
      try { const r = readJsonFileCompat(path.join(dir, "status.json")); const st = r.ok ? r.value : null; ok = st !== null && typeof st === "object" && !Array.isArray(st); } catch { ok = false; }
      if (!ok) { const e = exposed("task not found", "roundtable_seats_task_unavailable"); e.statusCode = 404; throw e; }
      return dir;
    };
    const seatsReadScope = (sessionId) => {
      const ws = strictWorkspaceFor(sessionId);
      if (!ws) throw seatsScopeError("invalid or unknown session");
      const live = resolveLiveRoot(hostCtx, sessionId);
      if (!live.ok) throw seatsScopeError("live PRW root session not found");
      return { ws, live };
    };
    route("/api/prw-progress/roundtable-seats", "GET", async (_body, url) => {
      const sessionId = url.searchParams.get("sessionId") ?? "";
      const { ws, live } = seatsReadScope(sessionId);
      const id = url.searchParams.get("id") ?? "";
      const taskDir = seatsTaskDir(ws, id);
      // Only documented query fields are read; client-supplied scope fields (rootId/projectId/watchSessionId/...) are ignored.
      return seatsView({ taskDir, rootKey: live.rootId, id, writable: live.isChild !== true });
    });
    route("/api/prw-progress/roundtable-seats", "POST", async (body) => {
      const sessionId = typeof body.sessionId === "string" ? body.sessionId : "";
      const ws = strictWorkspaceFor(sessionId);
      if (!ws) throw seatsScopeError("invalid or unknown session");
      const live = resolveLiveRoot(hostCtx, sessionId);
      if (!live.ok || live.isChild || live.rootId !== sessionId) throw seatsScopeError("only the live PRW root session can change roundtable seats");
      const id = typeof body.id === "string" ? body.id : "";
      const taskDir = seatsTaskDir(ws, id);
      const state = readSeatsConfig(taskDir);
      if (state.status === "corrupt") { const e = withStatus("席位配置损坏，未写入；请修复或删除 roundtable/seats.json 后重试", 409); e.code = "roundtable_seats_corrupt"; throw e; }
      // Whitelist rebuild: only documented action fields are read; extra scope fields are ignored.
      const next = applySeatAction(state.config, { action: body.action, name: body.name, angle: body.angle, prompt: body.prompt, seatId: body.seatId, enabled: body.enabled });
      writeSeatsConfigAtomic(taskDir, next);
      return seatsView({ taskDir, rootKey: live.rootId, id, writable: true });
    });
    route("/api/prw-progress/auto-advance", "GET", async (_body, url) => {
      const ws = strictWorkspaceFor(url.searchParams.get("sessionId"));
      if (!ws) throw withStatus("invalid or unknown session", 403);
      return { ok: true, enabled: readAutoAdvanceState(autoAdvanceStatePath(prwHome)).enabled, managed: autoAdvance.isRunning(), watchedAgents: autoAdvance.tracked().length, ledger: readLedgerSafe(watchdogLedgerPath(prwHome)), runtime: readAutoAdvanceRuntime(autoAdvanceStatePath(prwHome), { safe: true }) };
    });
    route("/api/prw-progress/auto-advance", "POST", async (body) => {
      const ws = strictWorkspaceFor(body.sessionId);
      if (!ws) throw withStatus("invalid or unknown session", 403);
      if (typeof body.enabled !== "boolean") throw exposed("enabled must be boolean");
      autoAdvance.setEnabled(body.enabled);
      return { ok: true, enabled: autoAdvance.getEnabled(), managed: autoAdvance.isRunning(), runtime: readAutoAdvanceRuntime(autoAdvanceStatePath(prwHome), { safe: true }) };
    });
    route("/api/prw-progress/auto-advance/handover", "POST", async (body) => {
      const ws = strictWorkspaceFor(body.sessionId);
      if (!ws) throw withStatus("invalid or unknown session", 403);
      const scheduleService = hostCtx.get?.("schedule") ?? hostCtx.schedule;
      const result = await handoverLegacyWatchdog({ scheduleService, id: String(body.id ?? ""), sessionId: String(body.sessionId ?? ""), stateFile: watchdogLedgerPath(prwHome) });
      return { ok: Boolean(result.ok), ...result };
    });
    route("/api/prw-progress/auto-feedback", "GET", async (_body, url) => {
      const ws = strictWorkspaceFor(url.searchParams.get("sessionId"));
      if (!ws) throw withStatus("invalid or unknown session", 403);
      return { ok: true, ...uploader.status(), records: uploader.listRecords(), label: AUTO_FEEDBACK_LABEL, repo: GITHUB_REPO };
    });
    route("/api/prw-progress/auto-feedback", "POST", async (body) => {
      const ws = strictWorkspaceFor(body.sessionId);
      if (!ws) throw withStatus("invalid or unknown session", 403);
      if (typeof body.enabled !== "boolean") throw exposed("enabled must be boolean");
      uploader.setEnabled(body.enabled);
      if (body.enabled) startTaskWatcher(); else stopTaskWatcher();
      return { ok: true, ...uploader.status() };
    });
    route("/api/prw-progress/auto-feedback/retry", "POST", async (body) => {
      const ws = strictWorkspaceFor(body.sessionId);
      if (!ws) throw withStatus("invalid or unknown session", 403);
      const confirmRepost = body.confirmRepost === true;
      if (typeof body.fingerprint === "string" && body.fingerprint) {
        const result = await uploader.retry(body.fingerprint, { confirmRepost });
        return { ok: Boolean(result.ok), result };
      }
      const results = [];
      const records = Object.values(uploader._state().records || {});
      for (const rec of records) {
        if (!rec || !["failed", "rate_limited", "label_unverified", "unknown_outcome", "drafted"].includes(rec.status)) continue;
        results.push({ fingerprint: rec.fingerprint, ...(await uploader.retry(rec.fingerprint, { confirmRepost })) });
      }
      return { ok: true, results };
    });

    hostCtx.effect(() => () => { for (const dispose of disposers) { try { dispose(); } catch { /* ignore */ } } });
  });
}

function readLedgerSafe(file) {
  try { const r = readJsonFileCompat(file); const j = r.ok ? r.value : null; return { retiredCount: j && Array.isArray(j.retired) ? j.retired.length : 0 }; } catch { return { retiredCount: 0 }; }
}

/** Listen for a terminal request-timeout error and queue a continuation turn.
 * Capped at 3 auto-resumes per 10 minutes per agent so a broken provider cannot tight-loop.
 * Gated by consent + the merged auto-advance switch at injection time (queued items are dropped when off).
 * Peak/valley gate: during a model peak window without a valid override, the continuation is NOT injected
 * immediately; it stays pending with a one-shot timer for the next transition (plus a bounded recheck so
 * mid-peak user choices/CLI writes are observed). Valley (or continue_window / first continue_once) resumes.
 * Manual activity (agent/status running), watchdog injections and disposal cancel pending entries. */
export function installAutoResume(ctx, options = {}) {
  const stateFile = options.stateFile ?? autoAdvanceStatePath();
  const prwHome = options.prwHome ?? path.dirname(stateFile);
  const now = typeof options.now === "function" ? options.now : () => Date.now();
  const setTimeoutFn = typeof options.setTimeoutFn === "function" ? options.setTimeoutFn : setTimeout;
  const clearTimeoutFn = typeof options.clearTimeoutFn === "function" ? options.clearTimeoutFn : clearTimeout;
  const limiter = createResumeLimiter({ now });
  const pending = new Map();
  const PEAK_RECHECK_MS = 30_000;
  let disposed = false;
  const isAllowed = typeof options.isAllowed === "function" ? options.isAllowed : () => true;
  const enabledNow = () => { try { return readAutoAdvanceState(stateFile).enabled === true; } catch { return false; } };

  function rootIdOf(agent) {
    try {
      const r = ctx.subagents?.rootOf?.(agent) ?? ctx.get?.("subagents")?.rootOf?.(agent) ?? null;
      if (r && typeof r.id === "string" && r.id) return r.id;
    } catch { /* ignore */ }
    const sid = agent?.session?.header?.id;
    return typeof sid === "string" && sid ? sid : (typeof agent?.id === "string" && agent.id ? agent.id : null);
  }
  function routeOf(agent) {
    try {
      if (typeof options.peakRouteOf === "function") {
        const r = options.peakRouteOf(agent);
        if (r && typeof r.provider === "string" && r.provider && typeof r.model === "string" && r.model) return r;
      }
    } catch { /* ignore */ }
    try { return resolveAgentRoute(agent); } catch { return null; }
  }
  function gateFor(agent, t) {
    let cfg;
    try { cfg = readPeakState(prwHome).config; } catch { return null; }
    const route = routeOf(agent); const rootId = rootIdOf(agent);
    try {
      return evaluatePeakGate({ config: cfg, now: new Date(t), provider: route?.provider ?? null, model: route?.model ?? null, rootId });
    } catch { return null; }
  }
  function clearEntryTimer(entry) {
    if (entry && entry.timer !== null && entry.timer !== undefined) {
      try { clearTimeoutFn(entry.timer); } catch { /* ignore */ }
      entry.timer = null;
    }
  }
  function removePending(agentId) {
    const e = pending.get(agentId);
    if (!e) return;
    clearEntryTimer(e);
    pending.delete(agentId);
  }
  function cancelPendingForAgent(agentId) { removePending(agentId); }
  function cancelPendingForRoot(rootId) {
    if (!rootId) return;
    for (const [id, e] of [...pending.entries()]) {
      if (e.rootId === rootId || id === rootId) removePending(id);
    }
  }
  function injectResume(entry) {
    try {
      const reason = entry.reason;
      entry.agent.followup({
        id: randomUUID(),
        role: "user",
        source: { kind: "prw-auto-resume" },
        content: [{ type: "text", text: autoResumePrompt(reason) }],
      });
    } catch { /* the agent may have been disposed between idle and followup */ }
  }
  function schedulePeak(entry, gate) {
    if (disposed || pending.get(entry.agentId) !== entry || entry.firing) return;
    clearEntryTimer(entry);
    const t = now();
    if (!isAllowed() || !enabledNow()) { removePending(entry.agentId); return; }
    const g = gate ?? gateFor(entry.agent, t);
    if (!g || !g.isPeak || g.decision === "allow") { fireEntry(entry, g); return; }
    let delay = PEAK_RECHECK_MS;
    try {
      const nt = g.nextTransitionAt ? new Date(g.nextTransitionAt).getTime() : NaN;
      if (Number.isFinite(nt) && nt > t) delay = Math.min(nt - t, PEAK_RECHECK_MS);
    } catch { delay = PEAK_RECHECK_MS; }
    if (!Number.isFinite(delay) || delay < 0) delay = PEAK_RECHECK_MS;
    const timer = setTimeoutFn(() => {
      entry.timer = null;
      try { onPeakTimer(entry); } catch { /* ignore */ }
    }, delay);
    entry.timer = timer;
    try { timer?.unref?.(); } catch { /* ignore */ }
  }
  function onPeakTimer(entry) {
    if (disposed || pending.get(entry.agentId) !== entry) return;
    if (!isAllowed() || !enabledNow()) { removePending(entry.agentId); return; }
    const g = gateFor(entry.agent, now());
    if (!g || !g.isPeak || g.decision === "allow") { fireEntry(entry, g); return; }
    schedulePeak(entry, g);
  }
  function fireEntry(entry, gate) {
    if (disposed || pending.get(entry.agentId) !== entry || entry.firing) return;
    clearEntryTimer(entry);
    const agent = entry.agent;
    if (!agent) { pending.delete(entry.agentId); return; }
    if (!isAllowed() || !enabledNow()) { pending.delete(entry.agentId); return; }
    if (agent.status === "running") { pending.delete(entry.agentId); return; } // already resumed elsewhere
    // Keep the limiter (3 per 10 minutes per agent): a peak pause itself never consumes it; only a real injection does.
    if (!limiter.allow(entry.agentId)) { pending.delete(entry.agentId); return; }
    if (gate && gate.reason === "continue_once" && gate.windowKey) {
      try { consumePeakChoice(prwHome, entry.rootId, gate.windowKey, { now: now() }); } catch { /* ignore */ }
    }
    entry.firing = true;
    Promise.resolve(agent.whenIdle()).then(() => {
      if (disposed) return;
      if (pending.get(entry.agentId) !== entry) return; // cancelled by manual activity/dispose while waiting for idle
      pending.delete(entry.agentId);
      if (!isAllowed() || !enabledNow()) return;
      if (agent.status === "running") return;
      injectResume(entry);
    }).catch(() => { if (pending.get(entry.agentId) === entry) pending.delete(entry.agentId); });
  }
  function recheck() {
    if (disposed) return;
    for (const entry of [...pending.values()]) {
      if (entry.kind !== "peak" || entry.firing) continue;
      if (!isAllowed() || !enabledNow()) { removePending(entry.agentId); continue; }
      const g = gateFor(entry.agent, now());
      if (!g || !g.isPeak || g.decision === "allow") { clearEntryTimer(entry); fireEntry(entry, g); }
      else if (entry.timer === null || entry.timer === undefined) schedulePeak(entry, g);
    }
  }

  const offError = ctx.on("agent/error", (payload) => {
    const agent = payload?.agent;
    if (!isAllowed()) return; // consent gate: no limiter/pending/whenIdle side effects before consent (or after decline)
    if (!agent || !isTimeoutFailure(payload.error)) return;
    // R1: only prw-lead Agents (root or PRW child) receive the PRW continuation prompt.
    if (!isPrwAutoResumeAgent(agent, ctx)) return;
    if (disposed) return;
    if (!enabledNow()) return; // merged switch off: no new pending / no limiter consumption
    if (pending.has(agent.id)) return; // idempotent while a resume (immediate or peak-pending) is already queued
    const t = now();
    const rootId = rootIdOf(agent);
    const reason = payload.error?.message ?? payload.error?.code ?? "request timeout";
    const gate = gateFor(agent, t);
    if (gate && gate.isPeak && gate.decision !== "allow") {
      // Peak + no valid continue override: wait for valley (or a mid-peak user choice). Do NOT consume the limiter.
      const entry = { agentId: agent.id, agent, rootId, at: t, reason, kind: "peak", timer: null, firing: false, windowKey: gate.windowKey };
      pending.set(agent.id, entry);
      schedulePeak(entry, gate);
      return;
    }
    if (!limiter.allow(agent.id)) return;
    if (gate && gate.reason === "continue_once" && gate.windowKey) {
      try { consumePeakChoice(prwHome, rootId, gate.windowKey, { now: t }); } catch { /* ignore */ }
    }
    const entry = { agentId: agent.id, agent, rootId, at: t, reason, kind: "immediate", timer: null, firing: true };
    pending.set(agent.id, entry);
    Promise.resolve(agent.whenIdle()).then(() => {
      if (disposed) return;
      if (pending.get(agent.id) !== entry) return; // cancelled (manual resume/dispose) while waiting for idle
      pending.delete(agent.id);
      // Re-check consent + merged switch right before injecting: off => queued item is NOT injected.
      if (!isAllowed() || !enabledNow()) return;
      injectResume(entry);
    }).catch(() => { if (pending.get(agent.id) === entry) pending.delete(agent.id); });
  });
  const offDisposed = ctx.on("agent/disposed", (payload) => {
    const agent = payload?.agent;
    if (!agent?.id) return;
    removePending(agent.id);
    limiter.reset(agent.id);
  });
  // New activity (user message / watchdog injection / native resume) flips status to running:
  // that is a manual resume, so a pending peak auto-resume must not inject a duplicate later.
  const offStatus = ctx.on("agent/status", (payload) => {
    try {
      if (!payload || payload.status !== "running") return;
      const a = payload.agent; if (!a?.id) return;
      removePending(a.id);
      const rid = rootIdOf(a);
      if (rid && a.id === rid) cancelPendingForRoot(rid);
    } catch { /* ignore */ }
  });
  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const e of pending.values()) clearEntryTimer(e);
    pending.clear();
    limiter.clear();
    for (const off of [offError, offDisposed, offStatus]) { try { if (typeof off === "function") off(); } catch { /* ignore */ } }
  }
  ctx.effect(() => () => { try { dispose(); } catch { /* ignore */ } });
  return {
    limiter, dispose, recheck, cancelPendingForAgent, cancelPendingForRoot,
    pendingCount: () => pending.size,
    pendingSnapshot: () => [...pending.values()].map(e => ({ agentId: e.agentId, rootId: e.rootId, kind: e.kind, at: e.at, windowKey: e.windowKey ?? null })),
  };
}
