// Auto-feedback safe DTO + classifier. Everything that can leave the machine is built here,
// field by field, from a strict whitelist. No raw error messages / logs / paths / URLs are ever emitted.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { LOG_TYPES, redactSecrets } from "./prw-progress.mjs";
import { isTimeoutFailure } from "./prw-auto-resume.mjs";

export const AUTO_FEEDBACK_LABEL = "auto-feedback";
export const GITHUB_REPO = "scrwzk2bzc-a11y/prw";
export const GITHUB_API = "https://api.github.com";
export const MODULES = Object.freeze(["auto-resume", "agent-error", "watchdog", "task", "host-route", "manual"]);
export const KINDS = Object.freeze(["timeout", "agent-error", "watchdog-anomaly", "task-failed", "host-error", "manual"]);
export const MODULE_LABELS = Object.freeze({ "auto-resume": "自动拉起", "agent-error": "运行错误", watchdog: "自动巡检", task: "任务状态", "host-route": "插件服务", manual: "用户反馈" });
export const KIND_LABELS = Object.freeze({ timeout: "请求超时", "agent-error": "异常错误", "watchdog-anomaly": "进度停滞", "task-failed": "任务失败", "host-error": "服务异常", manual: "手动反馈" });
export const ERROR_CLASSES = Object.freeze(["timeout", "auth", "rate_limit", "invalid_request", "network", "server", "aborted", "unknown", "host_error"]);
const ACTORS = new Set(["lead", "pm", "review", "wh", "system", "user", "other"]);
const PLATFORMS = new Set(["win32", "darwin", "linux"]);
const ARCHES = new Set(["x64", "arm64", "ia32"]);
const PLACEHOLDER_TEXT = "[自由文本未上传]";
const PLACEHOLDER_EVIDENCE = "[未上传]";
const PLACEHOLDER_DATA = "[未上传]";
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isManualSubmissionId(v) { return typeof v === "string" && UUID_V4.test(v); }
function sha256Hex(v) { return crypto.createHash("sha256").update(String(v), "utf8").digest("hex"); }
export function projectAlias(salt, projectId) {
  if (!salt || !projectId) return null;
  return crypto.createHmac("sha256", String(salt)).update("project\0" + String(projectId), "utf8").digest("hex").slice(0, 12);
}

/** Classify an Agent error using only status/code/name/type (plus a boolean timeout check). Never emits the message. */
export function classifyAgentError(error) {
  const meta = { errorClass: "unknown", httpStatus: null, toolError: false };
  if (error === null || error === undefined) return meta;
  const seen = new Set();
  const str = (v) => typeof v === "string" ? v.toLowerCase() : "";
  const visit = (e, depth) => {
    if (!e || typeof e !== "object" || depth > 4 || seen.has(e)) return;
    seen.add(e);
    if (!meta.toolError && (str(e.name) === "toolbatchexecutionerror" || e.toolBatch === true || e.isToolBatch === true)) meta.toolError = true;
    if (meta.httpStatus === null) {
      for (const k of ["status", "statusCode"]) if (typeof e[k] === "number" && e[k] >= 100 && e[k] <= 599) { meta.httpStatus = e[k]; break; }
    }
    const codes = [str(e.code), str(e.name), str(e.type)].filter(Boolean);
    if (meta.errorClass === "unknown") {
      if (codes.some(c => /abort|cance(l)?l?ed/.test(c))) meta.errorClass = "aborted";
      else if (codes.some(c => /timeout|timedout|etimedout|esockettimedout/.test(c))) meta.errorClass = "timeout";
      else if (codes.some(c => /invalid_api_key|authentication|unauthori[sz]ed|forbidden|permission_denied|auth_error/.test(c))) meta.errorClass = "auth";
      else if (codes.some(c => /rate_limit|ratelimit|too_many_requests|throttl/.test(c))) meta.errorClass = "rate_limit";
      else if (codes.some(c => /invalid_request|bad_request|validation|context_length|model_not_found/.test(c))) meta.errorClass = "invalid_request";
      else if (codes.some(c => /^(econnreset|econnrefused|enotfound|eai_again|ehostunreach|enetunreach|epipe|und_err_socket|network_error)$/.test(c))) meta.errorClass = "network";
      else if (codes.some(c => /server_error|internal_error|service_unavailable|overloaded/.test(c))) meta.errorClass = "server";
    }
    for (const k of ["cause", "error"]) if (e[k] && typeof e[k] === "object") visit(e[k], depth + 1);
  };
  visit(error, 0);
  if (meta.errorClass === "unknown" && typeof error === "string") {
    if (/abort|cancel/i.test(error)) meta.errorClass = "aborted";
    else if (isTimeoutFailure(error)) meta.errorClass = "timeout";
  }
  if (meta.errorClass === "unknown" && meta.httpStatus !== null) {
    const s = meta.httpStatus;
    if (s === 401 || s === 403) meta.errorClass = "auth";
    else if (s === 429) meta.errorClass = "rate_limit";
    else if (s === 408) meta.errorClass = "timeout";
    else if (s === 400 || s === 404 || s === 409 || s === 422) meta.errorClass = "invalid_request";
    else if (s >= 500) meta.errorClass = "server";
  }
  if (meta.errorClass === "unknown" && isTimeoutFailure(error)) meta.errorClass = "timeout";
  return meta;
}

function safeVersion(v) { return typeof v === "string" && /^[0-9A-Za-z.+-]{1,32}$/.test(v) ? v : "unknown"; }
function safeMajorMinor(v) { const m = /^(\d+)\.(\d+)/.exec(String(v ?? "")); return m ? `${m[1]}.${m[2]}` : "unknown"; }
function profileKind(profile) {
  const p = String(profile ?? "").toLowerCase();
  if (p === "desktop") return "desktop";
  if (/^(cli|server|clientserver|headless|web)$/.test(p)) return "clientserver";
  return "unknown";
}

/** Whitelisted scalar environment; raw userAgent/language/free text never pass. */
export function buildEnvironment(raw = {}) {
  const r = raw && typeof raw === "object" ? raw : {};
  return {
    pluginVersion: safeVersion(r.pluginVersion), dshVersion: safeVersion(r.dshVersion),
    node: safeMajorMinor(r.node), electron: safeMajorMinor(r.electron),
    platform: PLATFORMS.has(r.platform) ? r.platform : "unknown",
    arch: ARCHES.has(r.arch) ? r.arch : "unknown",
    profileKind: profileKind(r.profile),
  };
}

export function safeLogRow(entry) {
  const e = entry && typeof entry === "object" ? entry : {};
  // Strict FULL ISO-8601 match; only the canonical "YYYY-MM-DDTHH:mm:ss" prefix (19 chars) is kept.
  // Anything after the seconds (fraction/zone/arbitrary suffix) is ignored, and an invalid string becomes "unknown".
  const m = typeof e.ts === "string" ? /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.exec(e.ts) : null;
  const ts = m ? m[1] : "unknown";
  const actorRaw = String(e.actor ?? "").toLowerCase();
  const actor = ACTORS.has(actorRaw) ? actorRaw : "other";
  const type = LOG_TYPES.includes(e.type) ? e.type : "other";
  return { ts, actor, type, message: PLACEHOLDER_TEXT, evidence: PLACEHOLDER_EVIDENCE, data: PLACEHOLDER_DATA };
}

export function safeProject(status, alias) {
  const s = status && typeof status === "object" ? status : null;
  if (!alias || !s) return null;
  const stage = typeof s.stage === "string" ? s.stage : "";
  const pct = Number(s.percent);
  return {
    projectAlias: alias,
    stageOk: /^[A-Za-z0-9._-]{1,48}$/.test(stage),
    percent: Number.isFinite(pct) ? Math.max(0, Math.min(100, Math.round(pct))) : 0,
    freePrw: typeof s.freePrw === "boolean" ? s.freePrw : null,
    blockerCount: Array.isArray(s.blockers) ? s.blockers.length : 0,
    done: s.done === true || /^(done|complete|completed|accepted|finished|closed|archived)$/i.test(stage),
    updatedDate: typeof s.updated === "string" && /^\d{4}-\d{2}-\d{2}/.test(s.updated) ? s.updated.slice(0, 10) : null,
  };
}

function sanitizeManualText(v, max) { return redactSecrets(typeof v === "string" ? v : (v == null ? "" : String(v))).slice(0, max); }

/**
 * Build the strict DTO.
 * @param {{module:string, kind:string, error?:unknown, errorClass?:string, httpStatus?:number|null, toolError?:boolean, hostErrorName?:string, submissionId?:string}} event
 * @param {{environment?:object, salt?:string|null, projectId?:string, status?:object, logs?:object[], manual?:object, submissionId?:string}} context
 */
export function buildAutoFeedbackPayload(event, context = {}) {
  const module = event?.module; const kind = event?.kind;
  if (!MODULES.includes(module) || !KINDS.includes(kind)) { const e = new Error("invalid auto-feedback event"); e.expose = true; throw e; }
  const alias = context.projectId && context.salt ? projectAlias(context.salt, context.projectId) : null;
  let meta;
  if (kind === "manual") meta = { errorClass: null, httpStatus: null, toolError: false };
  else if (module === "host-route" || kind === "host-error") meta = { errorClass: "host_error", httpStatus: null, toolError: false };
  else {
    const c = event.error !== undefined ? classifyAgentError(event.error) : {
      errorClass: ERROR_CLASSES.includes(event.errorClass) ? event.errorClass : "unknown",
      httpStatus: Number.isInteger(event.httpStatus) && event.httpStatus >= 100 && event.httpStatus <= 599 ? event.httpStatus : null,
      toolError: event.toolError === true,
    };
    meta = { errorClass: c.errorClass, httpStatus: c.httpStatus, toolError: Boolean(c.toolError) };
  }
  let fingerprint;
  if (kind === "manual") {
    const sid = event.submissionId ?? context.submissionId;
    if (!isManualSubmissionId(sid)) { const e = new Error("submissionId must be a UUID v4 generated per manual submission"); e.expose = true; throw e; }
    fingerprint = sha256Hex(["prw-auto-feedback", "manual", alias ?? "none", sid.toLowerCase()].join("\0")).slice(0, 16);
  } else {
    fingerprint = sha256Hex(["prw-auto-feedback", module, kind, meta.errorClass ?? "", meta.httpStatus == null ? "" : String(meta.httpStatus), meta.toolError ? "1" : "0", alias ?? "none"].join("\0")).slice(0, 16);
  }
  const dto = {
    schema: "prw-auto-feedback/1",
    fingerprint,
    module, kind,
    title: `[自动反馈][${MODULE_LABELS[module]}][${KIND_LABELS[kind]}] ${fingerprint}`,
    meta,
    environment: buildEnvironment(context.environment),
    project: context.projectId && alias && context.status ? safeProject(context.status, alias) : null,
    logs: context.projectId && alias && Array.isArray(context.logs) ? context.logs.slice(-20).map(safeLogRow) : null,
  };
  if (kind === "manual" && context.manual && typeof context.manual === "object") {
    const m = context.manual;
    dto.manual = {
      type: ["bug", "feature", "usage", "other"].includes(m.type) ? m.type : "other",
      title: sanitizeManualText(m.title, 200), description: sanitizeManualText(m.description, 8000),
      steps: sanitizeManualText(m.steps, 2000), expected: sanitizeManualText(m.expected, 2000), contact: sanitizeManualText(m.contact, 500),
    };
  }
  return dto;
}

function jsonBlock(obj) { return "````json\n" + JSON.stringify(obj, null, 2) + "\n````"; }

/** Render the Issue body / local draft ONLY from the already-sanitized DTO. */
export function renderAutoFeedbackBody(dto) {
  const lines = [];
  lines.push(`# 自动反馈 · ${MODULE_LABELS[dto.module] || dto.module} · ${KIND_LABELS[dto.kind] || dto.kind}`, "");
  lines.push(`- 类型：${dto.kind} / 模块：${dto.module}`);
  lines.push(`- 指纹：\`${dto.fingerprint}\``);
  lines.push(`- 标签：\`${AUTO_FEEDBACK_LABEL}\``, "");
  lines.push("## 环境（白名单标量）", "", jsonBlock(dto.environment), "");
  lines.push("## 当前项目进度摘要", "");
  if (dto.project) lines.push(jsonBlock(dto.project));
  else lines.push("（未绑定项目：项目进度摘要不可用；不附其他项目数据）", "", jsonBlock({ bound: false }));
  lines.push("", `## 最近项目日志（安全投影，最多 20 条${dto.logs ? `；${dto.logs.length} 条` : ""}）`, "");
  if (dto.logs) lines.push(jsonBlock(dto.logs));
  else lines.push("（未绑定项目：无匹配日志，0 条）", "", jsonBlock([]));
  if (dto.kind === "manual" && dto.manual) {
    lines.push("", "## 用户填写的反馈内容（用户显式点击提交，将公开）", "");
    lines.push(`- 类型：${dto.manual.type}`, "", "### 标题", "", dto.manual.title || "（空）", "", "### 发生了什么", "", dto.manual.description || "（空）");
    if (dto.manual.steps) lines.push("", "### 复现步骤", "", dto.manual.steps);
    if (dto.manual.expected) lines.push("", "### 预期结果", "", dto.manual.expected);
    if (dto.manual.contact) lines.push("", "### 联系方式（用户填写，可选）", "", dto.manual.contact);
  }
  lines.push("", "## 事件分类", "", jsonBlock(dto.meta), "");
  lines.push("---", "本 Issue 由 dsh-prw 自动反馈能力生成并上传（label: auto-feedback）。仅包含白名单字段：环境标量、项目进度枚举标量、日志时间/角色/类型（自由文本、evidence、data 均未上传）、错误分类枚举；不含证据原文、凭据、用户/模型对话或工具输出。", "");
  return redactSecrets(lines.join("\n"));
}

/** Load or lazily create the local HMAC salt (never sent anywhere). */
export function loadOrCreateSalt(saltFile) {
  try {
    const v = fs.readFileSync(saltFile, "utf8").trim();
    if (/^[0-9a-f]{64}$/.test(v)) return v;
  } catch (e) { if (!e || e.code !== "ENOENT") { /* fall through to create */ } }
  const salt = crypto.randomBytes(32).toString("hex");
  fs.mkdirSync(path.dirname(saltFile), { recursive: true });
  const tmp = `${saltFile}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, salt + "\n", { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tmp, saltFile);
  return salt;
}

export function scrubToken(text, token) {
  let s = String(text ?? "");
  if (token) s = s.split(String(token)).join("[REDACTED]");
  return redactSecrets(s);
}
