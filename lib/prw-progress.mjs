// PRW project progress + append-only project log (stdlib only).
import fs from "node:fs";
import path from "node:path";
import { parseJsonText, readJsonFileCompat, stripJsonText } from "./prw-json-compat.mjs";

export const LOG_TYPES = Object.freeze(["project", "stage", "task", "review", "model", "watchdog", "issue", "decision", "feedback"]);
const STATUS_FILE = "status.json";
const LOG_FILE = "PROJECT-LOG.jsonl";

export function nowPlus8(date = new Date()) {
  return new Date(date.getTime() + 8 * 3600 * 1000).toISOString().replace("Z", "+08:00");
}

export function redactSecrets(value) {
  let s = String(value ?? "");
  s = s.replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, "[REDACTED_PRIVATE_KEY]");
  s = s.replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/g, "[REDACTED_PRIVATE_KEY]");
  s = s.replace(/\bAKIA[0-9A-Z]{16}\b/g, "[REDACTED_AWS_KEY]");
  s = s.replace(/\bxox[baprs]-[A-Za-z0-9-]{16,}\b/g, "[REDACTED_SLACK_TOKEN]");
  s = s.replace(/github_pat_[A-Za-z0-9_]+/g, "[REDACTED_GITHUB_TOKEN]");
  s = s.replace(/\bgh[pousr]_[A-Za-z0-9_]+/g, "[REDACTED_GITHUB_TOKEN]");
  s = s.replace(/\bnpm_[A-Za-z0-9]+/g, "[REDACTED_NPM_TOKEN]");
  s = s.replace(/\bsk-[A-Za-z0-9_-]{10,}\b/g, "[REDACTED_API_KEY]");
  s = s.replace(/(Authorization\s*[:=]\s*Bearer\s+)[^\s"']+/gi, "$1[REDACTED]");
  s = s.replace(/((?:password|passwd|pwd|token|api[_-]?key)\s*[:=]\s*)[^\s,;]+/gi, "$1[REDACTED]");
  return s;
}

export function validateStatus(status) {
  const errors = [];
  if (!status || typeof status !== "object") return ["status must be an object"];
  if (typeof status.title !== "string" || !status.title.trim()) errors.push("title required");
  if (typeof status.stage !== "string" || !status.stage.trim()) errors.push("stage required");
  if (typeof status.percent !== "number" || !Number.isFinite(status.percent) || status.percent < 0 || status.percent > 100) errors.push("percent must be 0..100");
  if (status.freePrw !== undefined && typeof status.freePrw !== "boolean") errors.push("freePrw must be boolean");
  if (status.blocks !== undefined) {
    if (!Array.isArray(status.blocks)) errors.push("blocks must be an array");
    else status.blocks.forEach((b, i) => {
      if (!b || typeof b !== "object") { errors.push(`blocks[${i}] invalid`); return; }
      if (typeof b.id !== "string" || !b.id) errors.push(`blocks[${i}].id required`);
      if (typeof b.state !== "string") errors.push(`blocks[${i}].state required`);
      if (b.percent !== undefined && (typeof b.percent !== "number" || b.percent < 0 || b.percent > 100)) errors.push(`blocks[${i}].percent invalid`);
    });
  }
  // Optional v2 fields (goal/plan/outputs/verified/unverified/boundaries/risks/needsDecision/
  // failed/watchSessionId) are intentionally tolerated: legacy status files stay valid and
  // malformed optional values are simply ignored by readers (never fatal for the project).
  return errors;
}

export function readStatus(dir) {
  const p = path.join(dir, STATUS_FILE);
  const parsed = readJsonFileCompat(p);
  if (!parsed.ok) throw new Error(`invalid status.json: ${parsed.missing ? "file not found" : parsed.error}`);
  const status = parsed.value;
  const errors = validateStatus(status);
  if (errors.length) throw new Error(`invalid status.json: ${errors.join("; ")}`);
  return status;
}

function isPlainObject(v) { return v !== null && typeof v === "object" && !Array.isArray(v); }

/**
 * Lenient READ-ONLY normalization for status.json display (legacy/partial/oddly-typed fields).
 * Never writes back and never invents progress: invalid required fields get clearly-warned display defaults.
 * Unknown extra fields are kept untouched (future/old fields never make a task disappear).
 */
export function normalizeStatusForRead(raw, { id = "" } = {}) {
  const warnings = [];
  const fallback = () => ({ title: (typeof id === "string" && id) ? id : "unknown", stage: "unknown", percent: 0 });
  if (!isPlainObject(raw)) {
    warnings.push("status.json 不是 JSON 对象，已按降级视图保留任务（显示默认值不代表真实进度）");
    return { status: fallback(), warnings, degraded: true };
  }
  const status = { ...raw };
  if (typeof status.title !== "string" || !status.title.trim()) { warnings.push("status.title 缺失或无效，已用任务 id 兜底显示"); status.title = id || "unknown"; }
  if (typeof status.stage !== "string" || !status.stage.trim()) { warnings.push("status.stage 缺失或无效，已显示为 unknown"); status.stage = "unknown"; }
  if (typeof status.percent !== "number" || !Number.isFinite(status.percent) || status.percent < 0 || status.percent > 100) { warnings.push("status.percent 缺失或无效，显示为 0（不代表真实进度）"); status.percent = 0; }
  if (status.freePrw !== undefined && typeof status.freePrw !== "boolean") { warnings.push("status.freePrw 不是布尔值，已忽略（按未设置处理）"); delete status.freePrw; }
  if (status.blocks !== undefined) {
    if (!Array.isArray(status.blocks)) { warnings.push("status.blocks 不是数组，已忽略（无法展示任务块）"); delete status.blocks; }
    else {
      const blocks = [];
      status.blocks.forEach((b, i) => {
        if (!isPlainObject(b) || typeof b.id !== "string" || !b.id) { warnings.push(`status.blocks[${i}] 缺少有效 id，已跳过该任务块`); return; }
        const nb = { id: b.id };
        if (typeof b.state === "string") nb.state = b.state;
        else { nb.state = "unknown"; warnings.push(`status.blocks[${i}].state 缺失或无效，已显示为 unknown`); }
        if (b.percent !== undefined) {
          if (typeof b.percent === "number" && Number.isFinite(b.percent) && b.percent >= 0 && b.percent <= 100) nb.percent = b.percent;
          else warnings.push(`status.blocks[${i}].percent 无效，已忽略`);
        }
        if (typeof b.owner === "string") nb.owner = b.owner;
        blocks.push(nb);
      });
      status.blocks = blocks;
    }
  }
  for (const k of ["goal", "current", "next", "updated"]) {
    if (status[k] !== undefined && typeof status[k] !== "string") { warnings.push(`status.${k} 不是字符串，已忽略`); delete status[k]; }
  }
  for (const k of ["needsDecision", "blockers"]) {
    if (status[k] !== undefined && !Array.isArray(status[k])) { warnings.push(`status.${k} 不是数组，已忽略`); delete status[k]; }
  }
  if (status.plan !== undefined) {
    if (!isPlainObject(status.plan)) { warnings.push("status.plan 不是对象，已忽略"); delete status.plan; }
    else {
      const plan = { ...status.plan };
      for (const k of ["title", "goal"]) {
        if (plan[k] !== undefined && typeof plan[k] !== "string") { warnings.push(`status.plan.${k} 不是字符串，已忽略`); delete plan[k]; }
      }
      for (const k of ["deliverables", "doneCriteria", "inScope", "outOfScope", "acceptance"]) {
        if (plan[k] === undefined) continue;
        if (!Array.isArray(plan[k])) { warnings.push(`status.plan.${k} 不是数组，已忽略`); delete plan[k]; continue; }
        const arr = plan[k].filter((x) => typeof x === "string");
        if (arr.length !== plan[k].length) warnings.push(`status.plan.${k} 含非字符串条目，已忽略这些条目`);
        plan[k] = arr;
      }
      status.plan = plan;
    }
  }
  return { status, warnings, degraded: warnings.length > 0 };
}

/** Append one event. Never overwrites earlier lines. */
export function appendLog(dir, { actor, type, message, data, evidence }) {
  if (!actor || !message) throw Object.assign(new TypeError("actor and message are required"), { expose: true });
  if (!LOG_TYPES.includes(type)) throw Object.assign(new TypeError(`type must be one of: ${LOG_TYPES.join(", ")}`), { expose: true });
  fs.mkdirSync(dir, { recursive: true });
  const entry = {
    ts: nowPlus8(),
    actor: redactSecrets(actor),
    type,
    message: redactSecrets(message),
    ...(evidence ? { evidence: redactSecrets(evidence) } : {}),
    ...(data !== undefined ? { data: JSON.parse(redactSecrets(JSON.stringify(data))) } : {}),
  };
  fs.appendFileSync(path.join(dir, LOG_FILE), JSON.stringify(entry) + "\n", "utf8");
  return entry;
}

export function readLog(dir) {
  const p = path.join(dir, LOG_FILE);
  if (!fs.existsSync(p)) return [];
  const raw = stripJsonText(fs.readFileSync(p, "utf8"));
  if (!raw) return [];
  return raw.split(/\r?\n/).filter(Boolean).map((line, i) => {
    try { return JSON.parse(line.trim()); } catch { throw new Error(`invalid PROJECT-LOG.jsonl line ${i + 1}`); }
  });
}

/** Lenient log reader for task display: BOM/CRLF/whitespace tolerant; bad lines are skipped WITH a warning (never echoes raw content). */
export function readLogWithDiagnostics(dir) {
  const p = path.join(dir, LOG_FILE);
  if (!fs.existsSync(p)) return { log: [], warnings: [] };
  let raw;
  try { raw = fs.readFileSync(p, "utf8"); }
  catch (e) { return { log: [], warnings: [`PROJECT-LOG.jsonl 无法读取（${String(e?.code ?? "EIO").slice(0, 24)}），已忽略日志`] }; }
  const text = stripJsonText(raw);
  if (!text) return { log: [], warnings: [] };
  const log = []; const warnings = [];
  text.split(/\r?\n/).forEach((line, i) => {
    const t = line.trim();
    if (!t) return;
    let parsed;
    try { parsed = parseJsonText(t); } catch { parsed = { ok: false }; }
    if (!parsed.ok) { warnings.push(`PROJECT-LOG.jsonl 第 ${i + 1} 行无法解析，已跳过`); return; }
    if (!isPlainObject(parsed.value)) { warnings.push(`PROJECT-LOG.jsonl 第 ${i + 1} 行不是 JSON 对象，已跳过`); return; }
    log.push(parsed.value);
  });
  return { log, warnings };
}

export function summarize(dir) {
  const status = readStatus(dir);
  const log = readLog(dir);
  const countsByType = {};
  const countsByActor = {};
  for (const e of log) {
    countsByType[e.type] = (countsByType[e.type] || 0) + 1;
    countsByActor[e.actor] = (countsByActor[e.actor] || 0) + 1;
  }
  return {
    project: status.title, stage: status.stage, percent: status.percent,
    blocks: (status.blocks || []).map(b => ({ id: b.id, state: b.state, percent: b.percent ?? null })),
    logCount: log.length, countsByType, countsByActor,
    latestLog: log.length ? log[log.length - 1] : null,
    blockers: status.blockers || [],
    next: status.next || status.nextAction || null,
  };
}

export function renderProgressHtml(status, log) {
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const pct = Math.max(0, Math.min(100, Number(status.percent) || 0));
  const rows = (status.blocks || []).map(b => `<tr><td>${esc(b.id)}</td><td>${esc(b.state)}</td><td>${b.percent ?? ""}</td><td>${esc(b.owner || "")}</td></tr>`).join("");
  const logs = log.slice(-100).reverse().map(e => `<li><b>${esc(e.ts)}</b> · ${esc(e.actor)} · <code>${esc(e.type)}</code> — ${esc(e.message)}</li>`).join("");
  return `<!DOCTYPE html><html lang="zh-CN"><meta charset="utf-8"><title>${esc(status.title)} · PRW 进度</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{font:15px/1.6 "Segoe UI","Microsoft YaHei",sans-serif;margin:0;background:#0b1020;color:#eaf2ff}.w{max-width:1050px;margin:0 auto;padding:28px}h1{margin:0 0 4px}h2{font-size:17px;margin:24px 0 8px}.card{background:#121a31;border:1px solid #2c3e66;border-radius:14px;padding:16px;margin:12px 0}.bar{height:18px;border-radius:9px;background:#24304b;overflow:hidden}.fill{height:100%;background:linear-gradient(90deg,#7dd3fc,#86efac);width:${pct}%}.meta{color:#9fb0d0;font-size:13px}table{width:100%;border-collapse:collapse}td,th{padding:6px 10px;border-bottom:1px solid #263655;text-align:left}ul{padding-left:20px}li{margin:5px 0}code{color:#d8b4fe}.pill{display:inline-block;border:1px solid #4b6895;border-radius:99px;padding:2px 10px;margin-right:6px;font-size:12px}</style>
<div class="w"><h1>${esc(status.title)}</h1><div class="meta">PRW 项目进度 · stage: <span class="pill">${esc(status.stage)}</span> updated: ${esc(status.updated || "")}</div>
<div class="card"><div style="display:flex;justify-content:space-between;margin-bottom:8px"><b>${esc(status.current || status.next || "")}</b><b>${pct}%</b></div><div class="bar"><div class="fill"></div></div><div class="meta" style="margin-top:8px">下一步：${esc(status.next || "—")}</div></div>
<h2>任务块</h2><div class="card"><table><tr><th>ID</th><th>状态</th><th>%</th><th>负责</th></tr>${rows || '<tr><td colspan="4">暂无块</td></tr>'}</table></div>
<h2>项目日志（最近 100 条，倒序）</h2><div class="card"><ul>${logs || "<li>暂无日志</li>"}</ul></div></div></html>`;
}
