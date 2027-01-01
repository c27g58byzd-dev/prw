// Host-side helpers for the PRW sidebar API. Reads only <workspace>/.dsh/tasks/*.
import fs from "node:fs";
import path from "node:path";
import { validateStatus, normalizeStatusForRead, readLog, readLogWithDiagnostics, appendLog, redactSecrets, nowPlus8 } from "./prw-progress.mjs";
import { parseJsonText, readJsonFileCompat } from "./prw-json-compat.mjs";
import { buildFeedbackReport, validateFeedbackInput } from "./prw-feedback.mjs";
import { safeLogRow, buildEnvironment } from "./prw-auto-feedback.mjs";
import { buildExecutionView } from "./prw-display-compat.mjs";
import { stageLabelOf } from "./prw-stage-labels.mjs";

function apiError(message) { const e = new Error(message); e.expose = true; return e; }

export function tasksRoot(workspaceDir) {
  return path.join(path.resolve(workspaceDir), ".dsh", "tasks");
}

export function safeTaskId(id) {
  return typeof id === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id) && !id.includes("..");
}

function projectDir(workspaceDir, id) {
  if (!safeTaskId(id)) throw apiError("invalid task id");
  const root = tasksRoot(workspaceDir);
  const dir = path.resolve(root, id);
  if (!dir.startsWith(root + path.sep)) throw apiError("task id escapes tasks root");
  return dir;
}

/** Display-read of status.json: never throws for malformed data; returns null only when the file is missing. */
function readStatusForDisplay(sp, id) {
  let raw;
  try { raw = fs.readFileSync(sp, "utf8"); }
  catch (e) {
    if (e && e.code === "ENOENT") return null;
    const n = normalizeStatusForRead(null, { id });
    return { status: n.status, warnings: [`status.json 无法读取（${String(e?.code ?? "EIO").slice(0, 24)}），已按降级视图保留任务`], degraded: true, rawStatus: null, parsedOk: false };
  }
  const parsed = parseJsonText(raw);
  if (!parsed.ok) {
    const n = normalizeStatusForRead(null, { id });
    return { status: n.status, warnings: [`status.json 无法解析：${parsed.error}；任务已保留并降级显示`], degraded: true, rawStatus: null, parsedOk: false };
  }
  return { ...normalizeStatusForRead(parsed.value, { id }), rawStatus: parsed.value, parsedOk: true };
}

// ---------- display compatibility view (read-only; never writes task files) ----------

const API_WARNING_MAX_ITEMS = 40;
const API_WARNING_MAX_CHARS = 300;

function isPlainObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

/**
 * Sanitize, dedupe, truncate and cap API warning lists.
 * Secrets are redacted with the existing redactSecrets() patterns; raw file content is never added here.
 * Returns at most API_WARNING_MAX_ITEMS + 1 entries (the last one is an omission notice when truncated).
 */
export function sanitizeWarnings(...groups) {
  const seen = new Set();
  const out = [];
  let omitted = 0;
  for (const g of groups) {
    const list = Array.isArray(g) ? g : (g === undefined || g === null ? [] : [g]);
    for (const raw of list) {
      let t = redactSecrets(String(raw ?? "")).replace(/\s+/g, " ").trim();
      if (!t) continue;
      if (t.length > API_WARNING_MAX_CHARS) t = t.slice(0, API_WARNING_MAX_CHARS - 1) + "…";
      if (seen.has(t)) continue;
      if (out.length >= API_WARNING_MAX_ITEMS) { omitted += 1; continue; }
      seen.add(t);
      out.push(t);
    }
  }
  if (omitted > 0) {
    const tail = `……另有 ${omitted} 条诊断已省略`;
    if (!seen.has(tail)) out.push(tail);
  }
  return out;
}

// Display-only hints stay in executionView.warnings; they must not flip legacy warnings/degraded on the task.
const VIEW_DISPLAY_ONLY_PATTERNS = [
  /^旧版计划：/,
  /暂无工作拆分明细/,
  /工作区按 status\.blocks 旧任务块展示/,
  /为字符串，已按旧文字行展示/,
  /已按子项推导为/,
  /与子项派生/,
  /以子项派生值为准/,
  /标记占位但/,
  /已按占位显示/,
  /……另有 \d+ 条诊断已省略/,
];

function isViewDataWarning(w) {
  if (typeof w !== "string" || !w) return false;
  return !VIEW_DISPLAY_ONLY_PATTERNS.some((re) => re.test(w));
}

/**
 * Build the raw-status view fed to buildExecutionView: keep raw blocks (string legacy rows and
 * object title/note/owner are preserved), raw percent (invalid -> statusPercent null) and normalized
 * title/stage. Other status fields are not consumed by the view, so they are deliberately omitted
 * (legacy `status` keeps normalizeStatusForRead semantics untouched).
 */
function viewStatusFrom(rawStatus, normalizedStatus) {
  if (!isPlainObject(rawStatus)) return null;
  const s = { title: normalizedStatus.title, stage: normalizedStatus.stage, percent: rawStatus.percent };
  if (Object.prototype.hasOwnProperty.call(rawStatus, "blocks")) s.blocks = rawStatus.blocks;
  return s;
}

export function decorateConsistency(c) {
  if (!c || typeof c !== "object") return null;
  const diff = Number(c.diff);
  const direction = !Number.isFinite(diff) || diff === 0 ? "equal" : (diff > 0 ? "status_higher" : "plan_higher");
  return { ...c, direction, statusHigher: Number.isFinite(diff) && diff > 0 };
}

export function safeBuildExecutionView(plan, statusForView, opts) {
  try {
    const view = buildExecutionView(plan, statusForView, opts);
    const warnings = sanitizeWarnings(view.warnings);
    return { ...view, warnings, degraded: warnings.length > 0 };
  } catch {
    return {
      schemaVersion: 1, kind: "none", source: null, fixedThreePhases: false, legacy: false,
      items: [], blocks: [], planPercent: null, statusPercent: null, consistency: null,
      phases: [], planExtra: null,
      warnings: ["展示兼容视图生成异常，已降级为 status 基本信息"], degraded: true,
    };
  }
}

function buildExecutionForTask(res, planRes, id) {
  const statusForView = res.parsedOk ? viewStatusFrom(res.rawStatus, res.status) : null;
  const view = safeBuildExecutionView(planRes.plan, statusForView, { id, planWarnings: planRes.warnings });
  view.consistency = decorateConsistency(view.consistency);
  const viewDataWarnings = view.warnings.filter(isViewDataWarning);
  return { view, viewDataWarnings };
}

export function listTaskProjects(workspaceDir) {
  const root = tasksRoot(workspaceDir);
  if (!fs.existsSync(root)) return [];
  const out = [];
  let entries;
  try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { return []; }
  for (const ent of entries) {
    if (!ent.isDirectory() || !safeTaskId(ent.name)) continue;
    const dir = path.join(root, ent.name);
    const sp = path.join(dir, "status.json");
    if (!fs.existsSync(sp)) continue;
    try {
      const res = readStatusForDisplay(sp, ent.name);
      if (!res) continue; // status.json vanished between existsSync and read: same as no status
      const planRes = readExecutionPlanWithDiagnostics(dir);
      const { view, viewDataWarnings } = buildExecutionForTask(res, planRes, ent.name);
      const warnings = sanitizeWarnings(res.warnings, planRes.warnings, viewDataWarnings);
      let mtimeMs = 0;
      try { mtimeMs = fs.statSync(sp).mtimeMs; } catch { /* keep 0 */ }
      const status = res.status;
      out.push({
        id: ent.name, title: status.title, stage: status.stage, percent: status.percent,
        stageLabel: stageLabelOf(status.stage),
        updated: typeof status.updated === "string" ? status.updated : new Date(mtimeMs).toISOString(), mtimeMs,
        warnings, degraded: warnings.length > 0,
        executionKind: view.kind, planPercent: view.planPercent, consistency: view.consistency, warningCount: warnings.length,
      });
    } catch {
      // One unreadable/broken task must never break the whole list: keep a basic degraded row.
      let mtimeMs = 0;
      try { mtimeMs = fs.statSync(sp).mtimeMs; } catch { /* keep 0 */ }
      const warnings = ["任务列表读取异常，已降级为基本信息"];
      out.push({
        id: ent.name, title: ent.name, stage: "unknown", percent: 0,
        stageLabel: stageLabelOf("unknown"),
        updated: new Date(mtimeMs).toISOString(), mtimeMs,
        warnings, degraded: true,
        executionKind: "none", planPercent: null, consistency: null, warningCount: warnings.length,
      });
    }
  }
  return out.sort((a, b) => (b.updated ?? "").localeCompare(a.updated ?? "") || b.mtimeMs - a.mtimeMs);
}

export function readTaskProject(workspaceDir, id) {
  const dir = projectDir(workspaceDir, id);
  const sp = path.join(dir, "status.json");
  if (!fs.existsSync(sp)) throw apiError("project status not found");
  const res = readStatusForDisplay(sp, id);
  if (!res) throw apiError("project status not found");
  const logRes = readLogWithDiagnostics(dir);
  const extraWarnings = [];
  let reviewRules = "";
  try { reviewRules = readReviewRules(workspaceDir, id); }
  catch (e) { extraWarnings.push(`REVIEW-RULES.md 无法读取（${String(e?.code ?? "EIO").slice(0, 24)}），已忽略`); }
  const planRes = readExecutionPlanWithDiagnostics(dir);
  const { view, viewDataWarnings } = buildExecutionForTask(res, planRes, id);
  const warnings = sanitizeWarnings(res.warnings, logRes.warnings, extraWarnings, planRes.warnings, viewDataWarnings);
  return {
    // Non-destructive display field for the bilingual sidebar: original `stage` stays untouched.
    id, status: { ...res.status, stageLabel: stageLabelOf(res.status.stage) }, log: logRes.log, reviewRules, execution: planRes.plan,
    executionView: view, warnings, degraded: warnings.length > 0,
  };
}

/**
 * execution-plan.json diagnostic read. Missing => {plan:null, warnings:[]} (normal legacy blocks fallback, no warning).
 * Unreadable/unparseable/unsupported shape => plan:null + a diagnostic warning (never silently null).
 * Unknown extra fields are preserved; schemaVersion is tolerated as optional for legacy files (warned).
 */
export function readExecutionPlanWithDiagnostics(taskDir) {
  const p = path.join(taskDir, "execution-plan.json");
  let raw;
  try { raw = fs.readFileSync(p, "utf8"); }
  catch (e) {
    if (e && e.code === "ENOENT") return { plan: null, warnings: [] };
    return { plan: null, warnings: [`execution-plan.json 无法读取（${String(e?.code ?? "EIO").slice(0, 24)}），已回退旧任务块视图`] };
  }
  const parsed = parseJsonText(raw);
  if (!parsed.ok) return { plan: null, warnings: [`execution-plan.json 无法解析（${parsed.error}），已回退旧任务块视图`] };
  const j = parsed.value;
  if (!j || typeof j !== "object" || Array.isArray(j)) return { plan: null, warnings: ["execution-plan.json 不是 JSON 对象，已回退旧任务块视图"] };
  if (j.schemaVersion !== undefined && j.schemaVersion !== 1) return { plan: null, warnings: ["execution-plan.json schemaVersion 不受支持，已回退旧任务块视图"] };
  if (!Array.isArray(j.items)) return { plan: null, warnings: ["execution-plan.json 缺少 items 数组，已回退旧任务块视图"] };
  const warnings = [];
  if (j.schemaVersion === undefined) warnings.push("execution-plan.json 缺少 schemaVersion，已按 v1 兼容展示");
  return { plan: j, warnings };
}

/** Backward-compatible plan reader: plan object or null (old blocks view fallback). */
export function readExecutionPlan(taskDir) {
  return readExecutionPlanWithDiagnostics(taskDir).plan;
}

export function readReviewRules(workspaceDir, id) {
  const p = path.join(projectDir(workspaceDir, id), "REVIEW-RULES.md");
  try { return fs.readFileSync(p, "utf8"); } catch (e) { if (e && e.code === "ENOENT") return ""; throw e; }
}

export function writeReviewRules(workspaceDir, id, rules) {
  const dir = projectDir(workspaceDir, id);
  if (!fs.existsSync(path.join(dir, "status.json"))) throw apiError("project status not found");
  const text = String(rules ?? "");
  if (text.length > 20000) throw apiError("review rules too long (max 20000 chars)");
  fs.writeFileSync(path.join(dir, "REVIEW-RULES.md"), text, "utf8");
  return text;
}

export function appendTaskLog(workspaceDir, id, input) {
  const dir = projectDir(workspaceDir, id);
  if (!fs.existsSync(path.join(dir, "status.json"))) throw apiError("project status not found");
  const actor = String(input?.actor ?? "Lead").trim() || "Lead";
  const type = String(input?.type ?? "project");
  const message = String(input?.message ?? "").trim();
  if (!message) throw apiError("message required");
  let data;
  if (input?.data !== undefined) {
    if (!input.data || typeof input.data !== "object" || Array.isArray(input.data)) throw apiError("data must be a plain JSON object");
    let text; try { text = JSON.stringify(input.data); } catch { throw apiError("data must be JSON-serializable"); }
    if (typeof text !== "string" || text.length > 8192) throw apiError("data too large (max 8192 characters)");
    data = input.data;
  }
  return appendLog(dir, { actor, type, message, evidence: input?.evidence ? String(input.evidence) : undefined, ...(data !== undefined ? { data } : {}) });
}

/** Set the per-project free-PRW switch. It must be false whenever any actual
 * executing model is paid/mixed; true only when all executing models are free. */
export function setFreePrw(workspaceDir, id, enabled) {
  if (typeof enabled !== "boolean") throw apiError("enabled must be boolean");
  const dir = projectDir(workspaceDir, id);
  const sp = path.join(dir, "status.json");
  if (!fs.existsSync(sp)) throw apiError("project status not found");
  const parsed = readJsonFileCompat(sp);
  if (!parsed.ok) throw apiError(`invalid status.json: ${parsed.missing ? "file not found" : parsed.error}`);
  const status = parsed.value;
  const errors = validateStatus(status);
  if (errors.length) throw apiError(`invalid status.json: ${errors.join("; ")}`);
  status.freePrw = enabled;
  status.updated = nowPlus8();
  fs.writeFileSync(sp, JSON.stringify(status, null, 2) + "\n", "utf8");
  return status;
}

export function redactForApi(value) { return redactSecrets(JSON.stringify(value)); }

/** Build and save a local feedback Markdown bundle. No external submission happens here. */
export function saveFeedback(workspaceDir, input, context = {}) {
  if (!input || typeof input !== "object") throw apiError("feedback must be an object");
  if (input.consent !== true) { const e = new Error("请点击明确的提交按钮（consent:true）后再生成/上传反馈"); e.expose = true; throw e; }
  const projectId = typeof input.projectId === "string" ? input.projectId : "";
  if (!projectId) { const e = new Error("请先选择项目后再提交反馈（固定三项需要绑定项目）"); e.expose = true; throw e; }
  // Whitelist-rebuild the input: includeEnv/includeLogs/includeStatus and any extra keys are ignored.
  const cleanInput = { type: input.type, title: input.title, description: input.description, steps: input.steps, expected: input.expected, contact: input.contact };
  const errors = validateFeedbackInput(cleanInput);
  if (errors.length) throw apiError(errors.join("; "));
  const p = readTaskProject(workspaceDir, projectId);
  const st = p.status;
  const projectStatus = {
    stageOk: /^[A-Za-z0-9._-]{1,48}$/.test(String(st.stage ?? "")),
    percent: Number.isFinite(Number(st.percent)) ? Math.max(0, Math.min(100, Math.round(Number(st.percent)))) : 0,
    freePrw: typeof st.freePrw === "boolean" ? st.freePrw : null,
    blockerCount: Array.isArray(st.blockers) ? st.blockers.length : 0,
    done: st.done === true,
    updatedDate: typeof st.updated === "string" && /^\d{4}-\d{2}-\d{2}/.test(st.updated) ? st.updated.slice(0, 10) : null,
  };
  const logs = p.log.slice(-20).map(safeLogRow);
  const report = buildFeedbackReport(cleanInput, { ...context, environment: buildEnvironment(context.environment), projectId: "local", projectStatus, logs });
  const dir = path.join(workspaceDir, ".dsh", "feedback");
  fs.mkdirSync(dir, { recursive: true });
  const stamp = nowPlus8().slice(0, 19).replace(/[-:T]/g, "");
  let file = path.join(dir, `feedback-${stamp}.md`);
  for (let i = 2; fs.existsSync(file); i++) file = path.join(dir, `feedback-${stamp}-${i}.md`);
  fs.writeFileSync(file, report.markdown, "utf8");
  return {
    ok: true,
    fingerprintProject: projectId,
    file: path.relative(workspaceDir, file).replace(/\\/g, "/"),
    absolutePath: file,
    title: report.title,
    markdown: report.markdown,
  };
}
