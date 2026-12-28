// Host-side helpers for the PRW sidebar API. Reads only <workspace>/.dsh/tasks/*.
import fs from "node:fs";
import path from "node:path";
import { validateStatus, readLog, appendLog, redactSecrets, nowPlus8 } from "./prw-progress.mjs";
import { buildFeedbackReport, validateFeedbackInput } from "./prw-feedback.mjs";
import { safeLogRow, buildEnvironment } from "./prw-auto-feedback.mjs";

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

export function listTaskProjects(workspaceDir) {
  const root = tasksRoot(workspaceDir);
  if (!fs.existsSync(root)) return [];
  const out = [];
  for (const ent of fs.readdirSync(root, { withFileTypes: true })) {
    if (!ent.isDirectory() || !safeTaskId(ent.name)) continue;
    const sp = path.join(root, ent.name, "status.json");
    if (!fs.existsSync(sp)) continue;
    try {
      const status = JSON.parse(fs.readFileSync(sp, "utf8"));
      if (validateStatus(status).length) continue;
      const mtimeMs = fs.statSync(sp).mtimeMs;
      out.push({ id: ent.name, title: status.title, stage: status.stage, percent: status.percent, updated: status.updated ?? new Date(mtimeMs).toISOString(), mtimeMs });
    } catch { /* skip malformed project status */ }
  }
  return out.sort((a, b) => (b.updated ?? "").localeCompare(a.updated ?? "") || b.mtimeMs - a.mtimeMs);
}

export function readTaskProject(workspaceDir, id) {
  const dir = projectDir(workspaceDir, id);
  const sp = path.join(dir, "status.json");
  if (!fs.existsSync(sp)) throw apiError("project status not found");
  const status = JSON.parse(fs.readFileSync(sp, "utf8"));
  const errors = validateStatus(status);
  if (errors.length) throw apiError(`invalid status.json: ${errors.join("; ")}`);
  return { id, status, log: readLog(dir), reviewRules: readReviewRules(workspaceDir, id), execution: readExecutionPlan(dir) };
}

/** execution-plan.json is the live work tree. Missing/invalid => null (old blocks view fallback). */
export function readExecutionPlan(taskDir) {
  const p = path.join(taskDir, "execution-plan.json");
  let raw;
  try { raw = fs.readFileSync(p, "utf8"); } catch (e) { if (e && e.code === "ENOENT") return null; return null; }
  try {
    const j = JSON.parse(raw);
    if (!j || typeof j !== "object" || j.schemaVersion !== 1 || !Array.isArray(j.items)) return null;
    return j;
  } catch { return null; }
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
  const status = JSON.parse(fs.readFileSync(sp, "utf8"));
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
