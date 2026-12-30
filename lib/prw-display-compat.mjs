// PRW 侧栏展示兼容/回退（纯函数，零依赖、无文件系统写入、不抛异常）。
// 设计：只读归一化 status 字段 / status.blocks / 旧 execution-plan，生成只读可序列化 JSON 的 executionView。
// 不依赖 lib/prw-execution-plan.mjs 或 client.js；不伪造阶段/进度：无可用 plan 时 items=[], planPercent=null。
// 调用方（Host）负责读文件；本模块只接收已解析的 JSON 对象/字符串，不持有任何落盘能力。

export const DISPLAY_VIEW_SCHEMA_VERSION = 1;
const WARNING_LIMIT = 60;

const TASK_STATUSES = new Set(["pending", "running", "done", "waiting"]);
const NODE_STATUSES = new Set(["pending", "running", "done", "blocked", "waiting"]);

function isPlainObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function addWarning(list, message) {
  if (list.length < WARNING_LIMIT) { list.push(message); return; }
  if (list.length === WARNING_LIMIT) list.push("……诊断条目过多，其余已省略");
}

/** 追加外部 warning 后统一截断，返回新数组。 */
export function capWarnings(list, limit = WARNING_LIMIT) {
  const out = [];
  for (const item of Array.isArray(list) ? list : []) {
    const text = typeof item === "string" ? item : String(item ?? "");
    if (!text) continue;
    if (out.length < limit) out.push(text);
    else if (out.length === limit) out.push("……诊断条目过多，其余已省略");
  }
  return out;
}

// ---------- JSON 文本容错（自包含；与 PM-33 的 json-compat 语义一致但零依赖） ----------

/** 去 BOM（可有多个）、去首尾空白；内部换行/CRLF/内容原样保留。 */
export function stripJsonText(raw) {
  let s = Buffer.isBuffer(raw) ? raw.toString("utf8") : String(raw ?? "");
  s = s.replace(/^\uFEFF+/, "").trim();
  return s;
}

/** 仅返回行/列，不回显原文（原文可能含秘密）。 */
export function describeJsonError(error, text) {
  const msg = String(error?.message ?? error ?? "invalid json");
  const m = /position\s+(\d+)/i.exec(msg);
  if (m) {
    const pos = Math.max(0, Math.min(Number(m[1]) || 0, text.length));
    const lines = text.slice(0, pos).split(/\r\n|\r|\n/);
    const line = lines.length;
    const col = lines[lines.length - 1].length + 1;
    return `JSON 解析失败（第 ${line} 行第 ${col} 列）`;
  }
  return "JSON 解析失败（语法或结构无效）";
}

/** 容错解析 JSON 文本（BOM/CRLF/首尾空白）；返回 {ok:true,value} 或 {ok:false,error}。 */
export function parseJsonText(raw) {
  const text = stripJsonText(raw);
  if (!text) return { ok: false, error: "JSON 内容为空" };
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch (e) {
    return { ok: false, error: describeJsonError(e, text) };
  }
}

// ---------- status.blocks 归一化 ----------

/**
 * 归一化 status.blocks（对象或字符串数组）。
 * 对象块：保留原字段（title/note/owner 等），补 title（缺省=id）、state（缺省 unknown）、percent（合法数字或 null）。
 * 字符串块：转为 {id:"legacy-<i>", title:text, state:"unknown", percent:null, legacyText:true}，不丢弃。
 * 返回 {blocks, warnings}；不修改入参。
 */
export function normalizeBlocks(blocks) {
  const warnings = [];
  if (blocks === undefined || blocks === null) return { blocks: [], warnings };
  if (!Array.isArray(blocks)) {
    warnings.push("status.blocks 不是数组，已忽略（无法展示任务块）");
    return { blocks: [], warnings };
  }
  const out = [];
  blocks.forEach((b, i) => {
    if (typeof b === "string") {
      const text = b.trim();
      if (!text) { addWarning(warnings, `status.blocks[${i}] 为空字符串，已跳过`); return; }
      out.push({ id: `legacy-${i + 1}`, title: text, state: "unknown", percent: null, legacyText: true });
      addWarning(warnings, `status.blocks[${i}] 为字符串，已按旧文字行展示（无进度）`);
      return;
    }
    if (!isPlainObject(b) || typeof b.id !== "string" || !b.id.trim()) {
      addWarning(warnings, `status.blocks[${i}] 缺少有效 id，已跳过该任务块`);
      return;
    }
    const nb = { ...b, id: b.id };
    nb.title = (typeof b.title === "string" && b.title.trim()) ? b.title : b.id;
    if (typeof b.state === "string" && b.state.trim()) nb.state = b.state;
    else { nb.state = "unknown"; addWarning(warnings, `status.blocks[${i}].state 缺失或无效，已显示为 unknown`); }
    if (b.percent === undefined || b.percent === null) nb.percent = null;
    else if (typeof b.percent === "number" && Number.isFinite(b.percent) && b.percent >= 0 && b.percent <= 100) nb.percent = b.percent;
    else { nb.percent = null; addWarning(warnings, `status.blocks[${i}].percent 无效，已忽略`); }
    out.push(nb);
  });
  return { blocks: out, warnings };
}

// ---------- status 字段类型归一化 ----------

function normalizeStringList(value, field, warnings) {
  if (value === undefined) return undefined;
  if (typeof value === "string") {
    const t = value.trim();
    if (!t) return [];
    addWarning(warnings, `status.${field} 是字符串，已按单条展示`);
    return [t];
  }
  if (!Array.isArray(value)) {
    addWarning(warnings, `status.${field} 不是数组，已忽略`);
    return undefined;
  }
  const out = [];
  let converted = 0;
  let dropped = 0;
  for (const it of value) {
    if (typeof it === "string") { out.push(it); continue; }
    if (isPlainObject(it)) {
      const t = typeof it.text === "string" ? it.text
        : typeof it.message === "string" ? it.message
          : typeof it.code === "string" ? it.code : null;
      if (t !== null) { out.push(t); converted += 1; } else dropped += 1;
      continue;
    }
    dropped += 1;
  }
  if (converted) addWarning(warnings, `status.${field} 含非字符串条目，已取 text/message/code 文本展示`);
  if (dropped) addWarning(warnings, `status.${field} 含无法展示的条目，已跳过`);
  return out;
}

function normalizeStringArrayField(status, field, warnings) {
  if (status[field] === undefined) return;
  if (!Array.isArray(status[field])) {
    addWarning(warnings, `status.${field} 不是数组，已忽略`);
    delete status[field];
    return;
  }
  const arr = status[field].filter((x) => typeof x === "string");
  if (arr.length !== status[field].length) addWarning(warnings, `status.${field} 含非字符串条目，已忽略这些条目`);
  status[field] = arr;
}

/**
 * 归一化 status.json 字段类型（不修改入参）。
 * 返回 {status, warnings, degraded, percentValid}；percentValid=false 表示 percent 是无效兜底 0（不代表真实进度）。
 */
export function normalizeStatusFields(raw, { id = "" } = {}) {
  const warnings = [];
  if (!isPlainObject(raw)) {
    addWarning(warnings, "status.json 不是 JSON 对象，已按降级视图保留任务（显示默认值不代表真实进度）");
    return { status: { title: id || "unknown", stage: "unknown", percent: 0 }, warnings, degraded: true, percentValid: false };
  }
  const status = { ...raw };
  if (typeof status.title !== "string" || !status.title.trim()) {
    addWarning(warnings, "status.title 缺失或无效，已用任务 id 兜底显示");
    status.title = id || "unknown";
  }
  if (typeof status.stage !== "string" || !status.stage.trim()) {
    addWarning(warnings, "status.stage 缺失或无效，已显示为 unknown");
    status.stage = "unknown";
  }
  const percentValid = typeof status.percent === "number" && Number.isFinite(status.percent) && status.percent >= 0 && status.percent <= 100;
  if (!percentValid) {
    addWarning(warnings, "status.percent 缺失或无效，显示为 0（不代表真实进度）");
    status.percent = 0;
  }
  if (status.freePrw !== undefined && typeof status.freePrw !== "boolean") {
    addWarning(warnings, "status.freePrw 不是布尔值，已忽略（按未设置处理）");
    delete status.freePrw;
  }
  for (const k of ["failed", "done"]) {
    if (status[k] !== undefined && typeof status[k] !== "boolean") { addWarning(warnings, `status.${k} 不是布尔值，已忽略`); delete status[k]; }
  }
  if (status.watchSessionId !== undefined && typeof status.watchSessionId !== "string") {
    addWarning(warnings, "status.watchSessionId 不是字符串，已忽略");
    delete status.watchSessionId;
  }
  if (Object.prototype.hasOwnProperty.call(status, "blocks")) {
    const nb = normalizeBlocks(status.blocks);
    status.blocks = nb.blocks;
    for (const w of nb.warnings) addWarning(warnings, w);
  }
  for (const k of ["goal", "current", "next", "updated", "evidence"]) {
    if (status[k] !== undefined && typeof status[k] !== "string") { addWarning(warnings, `status.${k} 不是字符串，已忽略`); delete status[k]; }
  }
  for (const k of ["needsDecision", "blockers", "risks"]) {
    const r = normalizeStringList(status[k], k, warnings);
    if (r === undefined) delete status[k]; else status[k] = r;
  }
  for (const k of ["outputs", "verified", "unverified", "boundaries"]) normalizeStringArrayField(status, k, warnings);
  if (status.plan !== undefined) {
    if (!isPlainObject(status.plan)) {
      addWarning(warnings, "status.plan 不是对象，已忽略");
      delete status.plan;
    } else {
      const plan = { ...status.plan };
      for (const k of ["title", "goal"]) {
        if (plan[k] !== undefined && typeof plan[k] !== "string") { addWarning(warnings, `status.plan.${k} 不是字符串，已忽略`); delete plan[k]; }
      }
      for (const k of ["deliverables", "doneCriteria", "inScope", "outOfScope", "acceptance"]) {
        if (plan[k] === undefined) continue;
        if (!Array.isArray(plan[k])) { addWarning(warnings, `status.plan.${k} 不是数组，已忽略`); delete plan[k]; continue; }
        const arr = plan[k].filter((x) => typeof x === "string");
        if (arr.length !== plan[k].length) addWarning(warnings, `status.plan.${k} 含非字符串条目，已忽略这些条目`);
        plan[k] = arr;
      }
      for (const k of ["version", "approvedAt"]) {
        if (plan[k] !== undefined && typeof plan[k] !== "string") { addWarning(warnings, `status.plan.${k} 不是字符串，已忽略`); delete plan[k]; }
      }
      status.plan = plan;
    }
  }
  const capped = capWarnings(warnings);
  return { status, warnings: capped, degraded: capped.length > 0, percentValid };
}

// ---------- execution-plan 节点归一化 ----------

function validId(v) {
  if (typeof v === "string" && v.trim()) return v;
  return null;
}

function normalizeTask(child, { phaseId, scopeLabel, index, idPrefix, warnings }) {
  if (!isPlainObject(child)) { addWarning(warnings, `${scopeLabel} 第 ${index + 1} 个任务不是对象，已跳过`); return null; }
  let id = validId(child.id) || validId(child.rowId);
  if (!id) {
    id = `auto-${idPrefix}-t${index + 1}`;
    addWarning(warnings, `任务缺少 id（${scopeLabel} 第 ${index + 1} 项），已用临时 id 显示`);
  }
  let title = (typeof child.title === "string" && child.title.trim()) ? child.title : null;
  if (title === null) { title = `（未命名任务 ${id}）`; addWarning(warnings, `任务 ${id} 缺少标题，已用占位显示`); }
  let percent;
  let percentKnown;
  if (typeof child.percent === "number" && Number.isFinite(child.percent) && child.percent >= 0 && child.percent <= 100) { percent = Math.round(child.percent); percentKnown = true; }
  else { percent = 0; percentKnown = false; addWarning(warnings, `任务 ${id}.percent 缺失或无效，显示 0（不代表真实进度）`); }
  let status;
  if (TASK_STATUSES.has(child.status)) status = child.status;
  else { status = "pending"; addWarning(warnings, `任务 ${id}.status 缺失或无效，显示为未开始`); }
  let step;
  if (typeof child.step === "string") step = child.step;
  else { if (child.step !== undefined) addWarning(warnings, `任务 ${id}.step 不是字符串，已忽略`); step = ""; }
  const node = { ...child, id, type: "task", title, percent, percentKnown, status, step };
  if (child.placeholder === true) node.placeholder = true; else delete node.placeholder;
  if (child.type !== undefined && child.type !== "task" && child.type !== "group") addWarning(warnings, `任务 ${id}.type 非 task，已按任务展示`);
  if (child.type === "group" || Array.isArray(child.children)) {
    addWarning(warnings, `任务 ${id} 带有嵌套 children，已按任务展示并忽略嵌套子项`);
    delete node.children;
  }
  return node;
}

function nodePct(n) {
  if (!n || typeof n !== "object") return 0;
  if (Array.isArray(n.children) && n.children.length > 0) {
    return Math.round(n.children.reduce((s, c) => s + nodePct(c), 0) / n.children.length);
  }
  const v = Number(n.percent);
  return Number.isFinite(v) ? Math.max(0, Math.min(100, Math.round(v))) : 0;
}

// 与 client.js derivePlan 的父级状态推导一致。
function deriveFromChildren(children) {
  const pct = Math.round(children.reduce((s, c) => s + nodePct(c), 0) / children.length);
  let status;
  if (children.every((c) => c.status === "done" || nodePct(c) >= 100)) status = "done";
  else if (children.every((c) => c.status === "pending")) status = "pending";
  else if (children.some((c) => c.status === "blocked")) status = "blocked";
  else if (children.some((c) => c.status === "waiting")) status = "waiting";
  else status = "running";
  return { pct, status };
}

function normalizeGroup(child, { phaseId, index, idPrefix, warnings }) {
  if (!isPlainObject(child)) { addWarning(warnings, `阶段 ${phaseId} 第 ${index + 1} 个子项不是对象，已跳过`); return null; }
  let id = validId(child.id) || validId(child.rowId);
  if (!id) { id = `auto-${idPrefix}-g${index + 1}`; addWarning(warnings, `分组缺少 id（阶段 ${phaseId} 第 ${index + 1} 项），已用临时 id 显示`); }
  let title = (typeof child.title === "string" && child.title.trim()) ? child.title : null;
  if (title === null) { title = `分组 ${id}`; addWarning(warnings, `分组 ${id} 缺少标题，已用占位显示`); }
  let mode;
  if (child.mode === "parallel" || child.mode === "serial") mode = child.mode;
  else { mode = "serial"; addWarning(warnings, `分组 ${id}.mode 缺失或无效，按串行展示`); }
  let brief;
  if (typeof child.brief === "string" && child.brief.trim()) brief = child.brief;
  else { brief = ""; addWarning(warnings, `分组 ${id} 缺少有效 brief，简报为空`); }
  const children = [];
  const groupPrefix = `${idPrefix}-${id}`;
  if (!Array.isArray(child.children)) {
    addWarning(warnings, `分组 ${id}.children 缺失或不是数组，已按空处理`);
  } else {
    child.children.forEach((g, k) => {
      if (!isPlainObject(g)) { addWarning(warnings, `分组 ${id} 第 ${k + 1} 个子项不是对象，已跳过`); return; }
      const t = normalizeTask(g, { phaseId, scopeLabel: `分组 ${id}`, index: k, idPrefix: groupPrefix, warnings });
      if (t) children.push(t);
    });
  }
  const rawPercentValid = typeof child.percent === "number" && Number.isFinite(child.percent) && child.percent >= 0 && child.percent <= 100;
  const rawStatus = NODE_STATUSES.has(child.status) ? child.status : null;
  let status, percent;
  if (children.length > 0) {
    const d = deriveFromChildren(children);
    status = d.status; percent = d.pct;
    if (rawStatus === null) addWarning(warnings, `分组 ${id}.status 缺失或无效，已按子项推导为 ${status}`);
    else if (rawStatus !== status) addWarning(warnings, `分组 ${id} 的原 status=${rawStatus} 与子项派生=${status} 不一致，显示以子项为准`);
    if (rawPercentValid && Math.round(child.percent) !== percent) addWarning(warnings, `分组 ${id} 的原 percent=${child.percent} 与子项派生=${percent} 不一致，显示以子项为准`);
  } else {
    status = rawStatus || "pending";
    percent = rawPercentValid ? Math.round(child.percent) : 0;
  }
  return { ...child, id, type: "group", title, mode, brief, children, status, percent };
}

/**
 * 归一化 execution-plan.items（阶段数组）：不修改入参、不抛异常。
 * 保留节点未知字段（如 chairs/waitingFor 等）；旧 id、缺 status/percent、坏子项均兜底并给 warning。
 * 有子项的阶段/分组：percent/status 以子项派生为准（与 client 展示口径一致），与原值不一致时给 warning。
 * 无子项的占位阶段：保持 pending/0，不生成子项。
 */
export function normalizeExecutionNodes(items) {
  const warnings = [];
  if (!Array.isArray(items)) {
    return { items: [], warnings: ["execution.items 缺失或不是数组，无法归一化"] };
  }
  const out = [];
  items.forEach((ph, i) => {
    if (!isPlainObject(ph)) { addWarning(warnings, `execution.items[${i}] 不是对象，已跳过`); return; }
    let id = validId(ph.id) || validId(ph.rowId);
    if (!id) { id = `auto-phase-${i + 1}`; addWarning(warnings, `阶段第 ${i + 1} 项缺少 id，已用临时 id 显示`); }
    let title = (typeof ph.title === "string" && ph.title.trim()) ? ph.title : null;
    if (title === null) { title = `阶段 ${id}`; addWarning(warnings, `阶段 ${id} 缺少标题，已用占位显示`); }
    if (ph.type !== undefined && ph.type !== "phase") addWarning(warnings, `execution.items[${i}].type 非 phase，已按阶段展示`);
    const children = [];
    if (!Array.isArray(ph.children)) {
      addWarning(warnings, `阶段 ${id}.children 缺失或不是数组，已按空处理`);
    } else {
      ph.children.forEach((c, j) => {
        if (!isPlainObject(c)) { addWarning(warnings, `阶段 ${id} 第 ${j + 1} 个子项不是对象，已跳过`); return; }
        if (c.type === "group" || Array.isArray(c.children)) {
          const g = normalizeGroup(c, { phaseId: id, index: j, idPrefix: id, warnings });
          if (g) children.push(g);
        } else {
          const t = normalizeTask(c, { phaseId: id, scopeLabel: `阶段 ${id}`, index: j, idPrefix: id, warnings });
          if (t) children.push(t);
        }
      });
    }
    const rawStatus = NODE_STATUSES.has(ph.status) ? ph.status : null;
    const rawPercentValid = typeof ph.percent === "number" && Number.isFinite(ph.percent) && ph.percent >= 0 && ph.percent <= 100;
    const rawPlaceholder = ph.placeholder === true;
    let status, percent, placeholder = rawPlaceholder;
    if (children.length > 0) {
      const d = deriveFromChildren(children);
      status = d.status; percent = d.pct;
      if (rawPlaceholder) addWarning(warnings, `阶段 ${id} 标记占位但有子项，显示以子项为准`);
      placeholder = false;
      if (rawStatus === null) addWarning(warnings, `阶段 ${id}.status 缺失或无效，已按子项推导为 ${status}`);
      else if (rawStatus !== status) addWarning(warnings, `阶段 ${id} 的原 status=${rawStatus} 与子项派生=${status} 不一致，显示以子项为准`);
      if (rawPercentValid && Math.round(ph.percent) !== percent) addWarning(warnings, `阶段 ${id} 的原 percent=${ph.percent} 与子项派生=${percent} 不一致，显示以子项为准`);
      if (!rawPercentValid && ph.percent !== undefined) addWarning(warnings, `阶段 ${id}.percent 无效，显示以子项派生值为准`);
    } else {
      if (rawPlaceholder) {
        status = "pending"; percent = 0; placeholder = true;
        if ((rawStatus !== null && rawStatus !== "pending") || (rawPercentValid && ph.percent !== 0)) {
          addWarning(warnings, `阶段 ${id} 标记占位但 status/percent 非 pending/0，已按占位显示（不计完成）`);
        }
      } else {
        status = rawStatus || "pending";
        percent = rawPercentValid ? Math.round(ph.percent) : 0;
        if (rawStatus === null && ph.status === undefined) addWarning(warnings, `阶段 ${id}.status 缺失，按未开始处理`);
        else if (rawStatus === null) addWarning(warnings, `阶段 ${id}.status 无效，按未开始处理`);
        if (!rawPercentValid && ph.percent !== undefined) addWarning(warnings, `阶段 ${id}.percent 无效，按 0 展示`);
      }
    }
    out.push({ ...ph, id, type: "phase", title, status, percent, placeholder, children });
  });
  const counts = new Map();
  for (const n of out) counts.set(n.id, (counts.get(n.id) || 0) + 1);
  for (const [id, c] of counts) if (c > 1) addWarning(warnings, `阶段 id 重复：${id}（出现 ${c} 次），展开状态可能互相影响`);
  return { items: out, warnings: capWarnings(warnings) };
}

/** 与 client.js nodePct/derivePlan/overallPct 同口径：叶子取整、父级（含 group）子项等权平均取整、三阶段等权平均取整。 */
export function deriveViewPercent(items) {
  const list = Array.isArray(items) ? items : [];
  const phases = list.map((ph) => ({
    id: ph && ph.id !== undefined ? ph.id : null,
    title: ph && typeof ph.title === "string" ? ph.title : "",
    percent: nodePct(ph),
    status: ph && typeof ph.status === "string" ? ph.status : "pending",
  }));
  const overall = phases.length > 0 ? Math.round(phases.reduce((s, p) => s + p.percent, 0) / phases.length) : 0;
  return { overall, phases };
}

function round2(n) { return Math.round(n * 100) / 100; }

/** 比较 status 手工进度与工作拆分派生进度；只产生提示，不修改任何值。 */
export function buildConsistency(statusPercent, planPercent) {
  if (typeof statusPercent !== "number" || !Number.isFinite(statusPercent)) return null;
  if (typeof planPercent !== "number" || !Number.isFinite(planPercent)) return null;
  const diff = round2(statusPercent - planPercent);
  const match = Math.abs(diff) <= 0.5;
  const text = match
    ? `status 进度与工作拆分派生一致（${statusPercent}%）`
    : `status 手工进度 ${statusPercent}% 与工作拆分派生 ${planPercent}% 相差 ${Math.abs(diff)}%（未自动改 status）`;
  return { statusPercent, planPercent, diff, match, text };
}

function finalizeView(v) {
  const warnings = capWarnings(v.warnings);
  return {
    schemaVersion: DISPLAY_VIEW_SCHEMA_VERSION,
    kind: v.kind,
    source: v.source,
    fixedThreePhases: v.fixedThreePhases === true,
    legacy: v.legacy === true,
    items: v.items,
    blocks: v.blocks,
    planPercent: v.planPercent,
    statusPercent: v.statusPercent,
    consistency: v.consistency,
    phases: v.phases,
    planExtra: v.planExtra,
    warnings,
    degraded: warnings.length > 0,
  };
}

/**
 * 只读生成 executionView。
 * @param {object|null|undefined} planRaw 已解析的 execution-plan.json（或 null）
 * @param {object|null|undefined} statusRaw 原始解析后的 status.json 值（建议传原始值；已归一化值也可）
 * @param {{id?:string, planWarnings?:string[], statusWarnings?:string[], extraWarnings?:string[]}} [opts]
 * @returns {{schemaVersion:number, kind:"plan"|"legacy-plan"|"blocks"|"none", source:string|null,
 *   fixedThreePhases:boolean, legacy:boolean, items:object[], blocks:object[],
 *   planPercent:number|null, statusPercent:number|null, consistency:object|null, phases:object[],
 *   planExtra:object|null, warnings:string[], degraded:boolean}}
 *
 * 规则：
 * - plan 可用（对象且 items 归一化后非空）→ kind=plan（恰好 phase-1/2/3 依次）或 legacy-plan；planPercent 由 items 派生。
 * - 无可用 plan → 不生成任何 phase 节点：有 status.blocks 则 kind=blocks（blocks 平铺，planPercent=null），
 *   否则 kind=none。绝不把 blocks 映射成固定阶段，也不计算 blocks 均值充当阶段进度。
 * - consistency 仅在 plan/legacy-plan 且有合法 statusPercent 时产生。
 */
export function buildExecutionView(planRaw, statusRaw, opts = {}) {
  const warnings = [];
  const push = (m) => addWarning(warnings, m);
  for (const w of Array.isArray(opts.statusWarnings) ? opts.statusWarnings : []) push(String(w));
  const base = normalizeStatusFields(statusRaw, { id: typeof opts.id === "string" ? opts.id : "" });
  for (const w of base.warnings) push(w);
  for (const w of Array.isArray(opts.planWarnings) ? opts.planWarnings : []) push(w);
  for (const w of Array.isArray(opts.extraWarnings) ? opts.extraWarnings : []) push(w);
  const status = base.status;
  const statusPercent = base.percentValid ? status.percent : null;

  let items = [];
  let planUsable = false;
  let planExtra = null;
  if (planRaw !== null && planRaw !== undefined) {
    if (!isPlainObject(planRaw)) push("execution-plan.json 不是 JSON 对象，已回退旧任务块视图");
    else if (planRaw.schemaVersion !== undefined && planRaw.schemaVersion !== 1) push(`execution-plan.json schemaVersion=${String(planRaw.schemaVersion).slice(0, 16)} 不受支持，已回退旧任务块视图`);
    else if (!Array.isArray(planRaw.items)) push("execution-plan.json 缺少 items 数组，已回退旧任务块视图");
    else {
      if (planRaw.schemaVersion === undefined) push("execution-plan.json 缺少 schemaVersion，已按 v1 兼容展示");
      const norm = normalizeExecutionNodes(planRaw.items);
      for (const w of norm.warnings) push(w);
      if (norm.items.length === 0) push("execution-plan.json 无有效阶段项，已回退旧任务块视图");
      else {
        items = norm.items;
        planUsable = true;
        const extra = {};
        for (const [k, v] of Object.entries(planRaw)) {
          if (k === "schemaVersion" || k === "updated" || k === "items") continue;
          extra[k] = v;
        }
        planExtra = Object.keys(extra).length > 0 ? extra : null;
      }
    }
  }

  if (planUsable) {
    const ids = items.map((x) => x.id);
    const fixedThreePhases = ids.length === 3 && ids[0] === "phase-1" && ids[1] === "phase-2" && ids[2] === "phase-3";
    if (!fixedThreePhases) {
      push(`旧版计划：阶段 id/数量为 ${ids.join("/") || "(空)"}（非固定 phase-1/phase-2/phase-3 三段），按兼容视图展示`);
    }
    const derived = deriveViewPercent(items);
    const planPercent = derived.overall;
    const consistency = buildConsistency(statusPercent, planPercent);
    return finalizeView({
      kind: fixedThreePhases ? "plan" : "legacy-plan",
      source: "execution-plan.json",
      fixedThreePhases,
      legacy: !fixedThreePhases,
      items,
      blocks: [],
      planPercent,
      statusPercent,
      consistency,
      phases: derived.phases,
      planExtra,
      warnings,
    });
  }

  // 无可用 plan：只回退展示已有 status.blocks（不映射阶段、不派生 planPercent）。
  const blocks = Array.isArray(status.blocks) ? status.blocks : [];
  if (blocks.length > 0) {
    push("未提供可用的 execution-plan.json，工作区按 status.blocks 旧任务块展示（非阶段计划，不参与进度派生）");
    return finalizeView({
      kind: "blocks",
      source: "status.blocks",
      fixedThreePhases: false,
      legacy: true,
      items: [],
      blocks,
      planPercent: null,
      statusPercent,
      consistency: null,
      phases: [],
      planExtra,
      warnings,
    });
  }
  push("未提供 execution-plan.json 且无旧任务块：暂无工作拆分明细（进度仅来自 status.json，无阶段明细）");
  return finalizeView({
    kind: "none",
    source: null,
    fixedThreePhases: false,
    legacy: false,
    items: [],
    blocks: [],
    planPercent: null,
    statusPercent,
    consistency: null,
    phases: [],
    planExtra,
    warnings,
  });
}
