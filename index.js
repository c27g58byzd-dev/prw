/**
 * DSH PRW bundle host entry.
 * - presets / skills are declared in cordis.patch.yml
 * - this Host half serves the sidebar API (consent gate, project progress, evidence pool, message board,
 *   auto-advance/watchdog, auto-feedback upload) and the PRW role runtime.
 */
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { listTaskProjects, readTaskProject, appendTaskLog, setFreePrw, writeReviewRules } from "./lib/prw-progress-api.mjs";
import { isTimeoutFailure, createResumeLimiter, autoResumePrompt, isPrwAutoResumeAgent } from "./lib/prw-auto-resume.mjs";
import { createRoleIdentityStore, defaultRoleIdentityFile } from "./lib/prw-role-identity.mjs";
import { ROLE_TABLE } from "./lib/prw-role-table.mjs";
import { installRoleRuntime, roleOfAgent } from "./lib/prw-role-runtime.mjs";
import { installRoleToolkit } from "./lib/prw-delegate-tool.mjs";
import { getSharedModelSelection, allowedRoutesFromCtx, isRouteAllowed, normalizeRoute, resolveLiveRoot, modelsView, MODEL_ROLES } from "./lib/prw-model-selection.mjs";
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

export const name = "dsh-prw";
// Needed by the preset-scope half (ctx.tools.register, ctx.subagents.startActivation). The host half
// still reaches webServer/agentPresets optionally through ctx.inject/ctx.get.
export const inject = ["tools", "subagents"];
export { installRoleRuntime };

const ROLE_PRESET_TOOLKIT = "preset-toolkit";
const FAILED_STAGE = /^(failed|error|aborted)$/i;

function createPrwIdentityStore() {
  return createRoleIdentityStore({ file: defaultRoleIdentityFile(), validRoles: new Set([...ROLE_TABLE.keys()].filter((id) => id !== "lead")) });
}

function readPackageVersion(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")).version ?? null; } catch { return null; }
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
      const toolkit = installRoleToolkit(ctx, { store: createPrwIdentityStore(), roleOf: roleOfAgent, logger: ctx.logger, modelSelection: getSharedModelSelection() });
      ctx.effect?.(() => () => { try { toolkit.dispose(); } catch { /* ignore */ } });
    } catch (error) {
      try { ctx.logger?.warn?.(`[prw-role] preset toolkit failed: ${error?.message ?? error}`); } catch { /* ignore */ }
      throw error;
    }
    return;
  }

  const prwHome = config?.prwHome ? String(config.prwHome) : defaultPrwHome();
  const consentOk = () => { try { return consentIsAccepted(prwHome); } catch { return false; } };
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
  const autoAdvance = createAutoAdvanceController({
    ctx, stateFile: autoAdvanceStatePath(prwHome), isAllowed: consentOk,
    now: config?.now, setIntervalFn: config?.setIntervalFn, clearIntervalFn: config?.clearIntervalFn,
    onWatchdogAnomaly: (a) => {
      try {
        const task = readBoundTasks(a.workspaceDir, a.sessionId).find(t => t.id === a.taskId);
        uploader.submitAuto({ module: "watchdog", kind: "watchdog-anomaly" }, { workspaceDir: a.workspaceDir, projectId: a.taskId, status: task?.status, logs: task ? readLog(task.dir).slice(-20) : [] }).catch(() => {});
      } catch { /* feedback must never break the watchdog */ }
    },
  });
  const intakeGate = installIntakeGate(ctx, { isAllowed: consentOk });
  const autoResumeHandle = installAutoResume(ctx, { stateFile: autoAdvanceStatePath(prwHome), isAllowed: consentOk, now: config?.now });

  // Error observer: ALL presets / ALL agents (independent from auto-advance). Only consent + auto-upload gate it.
  const errorObserver = ctx.on("agent/error", (payload) => {
    try {
      const agent = payload?.agent; if (!agent) return;
      if (!consentOk()) return;
      const cls = classifyAgentError(payload?.error);
      if (cls.errorClass === "aborted") return;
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
          const status = JSON.parse(fs.readFileSync(path.join(dir, "status.json"), "utf8"));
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
  ctx.effect?.(() => () => {
    try { roleRuntime.dispose(); } catch { /* ignore */ }
    try { autoAdvance.dispose(); } catch { /* ignore */ }
    try { intakeGate.dispose(); } catch { /* ignore */ }
    try { uploader.dispose(); } catch { /* ignore */ }
    try { taskTimer !== null && (config?.clearIntervalFn ?? clearInterval)(taskTimer); } catch { /* ignore */ }
    for (const off of [errorObserver, workspaceObserver, autoResumeHandle?.dispose]) { try { if (typeof off === "function") off(); } catch { /* ignore */ } }
  });
  syncBackground();

  if (config?.roleDebug === true) {
    globalThis.__prwRoleRuntimeDebug = { snapshot: () => roleRuntime.audit.slice(), roleOfAgent };
  }

  ctx.inject(["webServer"], (hostCtx) => {
    const server = hostCtx.webServer;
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
              } else sendJson(res, status, { ok: false, error: message });
            }
          },
        }));
      }
      if (skipConsent) def.skipConsent = true;
      def.methods.set(method, fn);
    };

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
      return { ok: true, workspace, tasks: listTaskProjects(workspace) };
    });
    route("/api/prw-progress/task", "GET", async (_body, url) => {
      const id = url.searchParams.get("id") ?? "";
      const ws = workspaceDirFor(url.searchParams.get("sessionId") ?? "");
      const p = readTaskProject(ws, id);
      if (p.status.failed === true || FAILED_STAGE.test(String(p.status.stage ?? ""))) {
        uploader.submitAuto({ module: "task", kind: "task-failed" }, { workspaceDir: ws, projectId: id, status: p.status, logs: p.log.slice(-20) }).catch(() => {});
      }
      return { ok: true, id: p.id, status: p.status, log: p.log.slice(-200), reviewRules: p.reviewRules ?? "", execution: p.execution ?? null, watchdogLog: readWatchdogLog(prwHome, 200).filter(e => e.taskId === id).slice(-50) };
    });
    route("/api/prw-progress/log", "POST", async (body) => ({
      ok: true, entry: appendTaskLog(workspaceDirFor(String(body.sessionId ?? "")), String(body.id ?? ""), body),
    }));
    route("/api/prw-progress/free-prw", "POST", async (body) => {
      if (typeof body.enabled !== "boolean") throw exposed("enabled must be boolean");
      // P1 preview: free PRW automatic detection / free routing is NOT shipped. Never claim or grant free routes.
      if (body.enabled === true) return { ok: false, code: "free_detector_unavailable", error: "免费 PRW 自动检测/免费路由未包含在预览版；不会扫描、不调用模型、不宣称免费。请使用默认或手动模型。", freePrw: false };
      const status = setFreePrw(workspaceDirFor(String(body.sessionId ?? "")), String(body.id ?? ""), false);
      return { ok: true, freePrw: status.freePrw, status };
    });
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
      return modelsView(hostCtx, getSharedModelSelection(), live);
    });
    route("/api/prw-progress/models", "POST", async (body) => {
      const sessionId = typeof body.sessionId === "string" ? body.sessionId : "";
      const ws = strictWorkspaceFor(sessionId);
      if (!ws) throw withStatus("invalid or unknown session", 403);
      const live = resolveLiveRoot(hostCtx, sessionId);
      if (!live.ok || live.isChild || live.rootId !== sessionId) { const e = withStatus("only the live PRW root session can change model pins", 403); e.code = "model_scope_unavailable"; throw e; }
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
      return modelsView(hostCtx, getSharedModelSelection(), live);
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
  try { const j = JSON.parse(fs.readFileSync(file, "utf8")); return { retiredCount: Array.isArray(j.retired) ? j.retired.length : 0 }; } catch { return { retiredCount: 0 }; }
}

/** Listen for a terminal request-timeout error and immediately queue a continuation turn.
 * Capped at 3 auto-resumes per 10 minutes per agent so a broken provider cannot tight-loop.
 * Gated by the merged auto-advance switch + consent at injection time (queued items are dropped when off). */
export function installAutoResume(ctx, options = {}) {
  const limiter = createResumeLimiter();
  const pending = new Set();
  const stateFile = options.stateFile ?? autoAdvanceStatePath();
  const isAllowed = typeof options.isAllowed === "function" ? options.isAllowed : () => true;
  const enabledNow = () => { try { return readAutoAdvanceState(stateFile).enabled === true; } catch { return false; } };
  const offError = ctx.on("agent/error", (payload) => {
    const agent = payload?.agent;
    if (!isAllowed()) return; // consent gate: no limiter/pending/whenIdle side effects before consent (or after decline)
    if (!agent || !isTimeoutFailure(payload.error)) return;
    // R1: only prw-lead Agents (root or PRW child) receive the PRW continuation prompt.
    if (!isPrwAutoResumeAgent(agent, ctx)) return;
    if (pending.has(agent.id) || !limiter.allow(agent.id)) return;
    pending.add(agent.id);
    Promise.resolve(agent.whenIdle()).then(() => {
      pending.delete(agent.id);
      // Re-check consent + merged switch right before injecting: off => queued item is NOT injected.
      if (!isAllowed() || !enabledNow()) return;
      try {
        const reason = payload.error?.message ?? payload.error?.code ?? "request timeout";
        agent.followup({
          id: randomUUID(),
          role: "user",
          source: { kind: "prw-auto-resume" },
          content: [{ type: "text", text: autoResumePrompt(reason) }],
        });
      } catch { /* the agent may have been disposed between idle and followup */ }
    }).catch(() => pending.delete(agent.id));
  });
  const offDisposed = ctx.on("agent/disposed", ({ agent }) => {
    if (!agent?.id) return;
    pending.delete(agent.id);
    limiter.reset(agent.id);
  });
  ctx.effect(() => () => { pending.clear(); limiter.clear(); try { typeof offError === "function" && offError(); } catch { /* ignore */ } try { typeof offDisposed === "function" && offDisposed(); } catch { /* ignore */ } });
  return { limiter, dispose() { pending.clear(); limiter.clear(); try { typeof offError === "function" && offError(); } catch { /* ignore */ } try { typeof offDisposed === "function" && offDisposed(); } catch { /* ignore */ } } };
}
