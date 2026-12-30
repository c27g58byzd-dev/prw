// PM-37: API integration tests for display-compat view wiring in lib/prw-progress-api.mjs.
// Temp workspaces only; never writes real task directories.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { listTaskProjects, readTaskProject, sanitizeWarnings, safeBuildExecutionView, decorateConsistency } from "../lib/prw-progress-api.mjs";

const sha = (buf) => crypto.createHash("sha256").update(buf).digest("hex");
const VIEW_KEYS = ["schemaVersion", "kind", "source", "fixedThreePhases", "legacy", "items", "blocks", "planPercent", "statusPercent", "consistency", "phases", "planExtra", "warnings", "degraded"].sort();
const tmpWs = (prefix = "prw-display-api-") => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

function writeTask(ws, id, { status, plan, statusRaw, planRaw } = {}) {
  const dir = path.join(ws, ".dsh", "tasks", id);
  fs.mkdirSync(dir, { recursive: true });
  if (statusRaw !== undefined) fs.writeFileSync(path.join(dir, "status.json"), statusRaw, "utf8");
  else if (status !== undefined) fs.writeFileSync(path.join(dir, "status.json"), JSON.stringify(status, null, 2), "utf8");
  if (planRaw !== undefined) fs.writeFileSync(path.join(dir, "execution-plan.json"), planRaw, "utf8");
  else if (plan !== undefined) fs.writeFileSync(path.join(dir, "execution-plan.json"), JSON.stringify(plan, null, 2), "utf8");
  return dir;
}

const validStatus = (over = {}) => ({ title: "演示", stage: "build", percent: 33, updated: "2026-12-29T21:00:00+08:00", ...over });
const taskNode = (id, percent, status = "done", extra = {}) => ({ id, type: "task", title: `任务 ${id}`, percent, status, step: `${id} done`, ...extra });
const groupNode = (id, children, extra = {}) => ({ id, type: "group", title: `组 ${id}`, mode: "parallel", brief: "简报", children, ...extra });

function cleanPlan() {
  return {
    schemaVersion: 1, updated: "2026-12-29T21:00:00+08:00",
    items: [
      { id: "phase-1", type: "phase", title: "阶段 1 · 方案与对齐", status: "done", percent: 100, placeholder: false, children: [taskNode("r1", 100)] },
      { id: "phase-2", type: "phase", title: "阶段 2 · 实现（串行阶段，内部并行）", status: "pending", percent: 0, placeholder: true, children: [] },
      { id: "phase-3", type: "phase", title: "阶段 3 · 验收与交付", status: "pending", percent: 0, placeholder: true, children: [] },
    ],
  };
}

function freeP2Plan() {
  return {
    schemaVersion: 1,
    items: [
      { id: "phase1", type: "phase", title: "P2-A", status: "done", children: [groupNode("g-backend", [taskNode("p2a-1", 100), taskNode("p2a-2", 100)]), taskNode("p2a-3", 100), taskNode("p2a-4", 100), taskNode("p2a-5", 100)] },
      { id: "phase2", type: "phase", title: "P2-B", status: "running", children: [taskNode("p2b-1", 100), taskNode("p2b-2", 100), taskNode("p2b-3", 100), taskNode("p2b-4", 100), taskNode("p2b-5", 100), taskNode("p2b-6", 100), taskNode("p2b-7", 0, "pending")] },
    ],
  };
}

function sidebarV2Plan() {
  return {
    schemaVersion: 1,
    items: [
      { id: "p1", type: "phase", title: "方案与对齐", children: [taskNode("1", 100), taskNode("2", 100)] },
      { id: "p2", type: "phase", title: "实现", children: [groupNode("g1", [taskNode("3", 100)]), groupNode("g2", [taskNode("7", 100)]), groupNode("g3", [taskNode("9", 100)])] },
      { id: "p3", type: "phase", title: "验收", children: [taskNode("11", 100), taskNode("12", 100), taskNode("13", 100)] },
    ],
  };
}

function walkFiles(root) {
  const out = {};
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (ent.isFile()) out[path.relative(root, p).replace(/\\/g, "/")] = { sha: sha(fs.readFileSync(p)), mtimeMs: fs.statSync(p).mtimeMs, size: fs.statSync(p).size };
    }
  };
  walk(root);
  return out;
}

test("01 readTaskProject: normal 3-phase plan exposes executionView (14 keys) and keeps legacy fields", () => {
  const ws = tmpWs();
  writeTask(ws, "clean-1", { status: validStatus({ title: "Clean", blocks: [] }), plan: cleanPlan() });
  const p = readTaskProject(ws, "clean-1");
  assert.equal(p.id, "clean-1");
  assert.equal(p.status.title, "Clean");
  assert.equal(p.status.percent, 33);
  assert.ok(Array.isArray(p.log));
  assert.equal(p.reviewRules, "");
  assert.equal(p.execution.updated, "2026-12-29T21:00:00+08:00");
  assert.deepEqual(p.warnings, []);
  assert.equal(p.degraded, false);
  const v = p.executionView;
  assert.deepEqual(Object.keys(v).sort(), VIEW_KEYS);
  assert.equal(v.schemaVersion, 1);
  assert.equal(v.kind, "plan");
  assert.equal(v.source, "execution-plan.json");
  assert.equal(v.fixedThreePhases, true);
  assert.equal(v.legacy, false);
  assert.equal(v.items.length, 3);
  assert.deepEqual(v.blocks, []);
  assert.equal(v.planPercent, 33);
  assert.equal(v.statusPercent, 33);
  assert.deepEqual(v.consistency, { statusPercent: 33, planPercent: 33, diff: 0, match: true, text: "status 进度与工作拆分派生一致（33%）", direction: "equal", statusHigher: false });
  assert.deepEqual(v.phases.map((x) => x.percent), [100, 0, 0]);
  assert.equal(v.planExtra, null);
  assert.deepEqual(v.warnings, []);
  assert.equal(v.degraded, false);
  const li = listTaskProjects(ws)[0];
  assert.equal(li.executionKind, "plan");
  assert.equal(li.planPercent, 33);
  assert.equal(li.consistency.direction, "equal");
  assert.equal(li.warningCount, 0);
  assert.equal(li.degraded, false);
});

test("02 missing plan + object blocks: kind=blocks, display hints stay in view warnings, top-level stays clean", () => {
  const ws = tmpWs();
  writeTask(ws, "blocks-object", {
    status: validStatus({
      title: "旧任务块", percent: 95,
      blocks: [
        { id: "b1", state: "done", percent: 100, owner: "PM", note: "有备注" },
        { id: "b2", title: "自定义标题", state: "done", percent: 100 },
      ],
    }),
  });
  const p = readTaskProject(ws, "blocks-object");
  const v = p.executionView;
  assert.equal(v.kind, "blocks");
  assert.equal(v.source, "status.blocks");
  assert.deepEqual(v.items, []);
  assert.equal(v.blocks.length, 2);
  assert.equal(v.blocks[0].title, "b1");
  assert.equal(v.blocks[0].owner, "PM");
  assert.equal(v.blocks[0].note, "有备注");
  assert.equal(v.blocks[0].state, "done");
  assert.equal(v.blocks[0].percent, 100);
  assert.equal(v.blocks[1].title, "自定义标题");
  assert.equal(v.planPercent, null);
  assert.equal(v.statusPercent, 95);
  assert.equal(v.consistency, null);
  assert.equal(v.items.some((x) => /^phase-\d$/.test(String(x.id))), false);
  assert.ok(v.warnings.some((w) => w.includes("非阶段计划")));
  assert.equal(v.degraded, true);
  assert.deepEqual(p.warnings, []);
  assert.equal(p.degraded, false);
  const li = listTaskProjects(ws)[0];
  assert.equal(li.executionKind, "blocks");
  assert.equal(li.planPercent, null);
  assert.equal(li.consistency, null);
  assert.equal(li.warningCount, 0);
  assert.deepEqual(li.warnings, []);
  assert.equal(li.degraded, false);
});

test("03 missing plan + string blocks: executionView.blocks keeps legacy text rows (legacy status drops them)", () => {
  const ws = tmpWs();
  writeTask(ws, "blocks-string", {
    status: validStatus({ title: "同步", percent: 100, blocks: ["真实安装/启用未放行", "E1/完整 F 矩阵不做"] }),
  });
  const p = readTaskProject(ws, "blocks-string");
  const v = p.executionView;
  assert.equal(v.kind, "blocks");
  assert.equal(v.blocks.length, 2);
  assert.deepEqual(v.blocks[0], { id: "legacy-1", title: "真实安装/启用未放行", state: "unknown", percent: null, legacyText: true });
  assert.equal(v.blocks[1].id, "legacy-2");
  assert.equal(v.planPercent, null);
  assert.equal(v.statusPercent, 100);
  assert.deepEqual(p.status.blocks, [], "legacy status normalize still skips string blocks");
  assert.ok(v.warnings.some((w) => w.includes("为字符串")));
  assert.ok(p.warnings.some((w) => w.includes("status.blocks[0] 缺少有效 id")));
  assert.equal(p.warnings.some((w) => w.includes("为字符串")), false, "display-only hint must not leak into top-level warnings");
  assert.equal(p.warnings.length, 2);
  assert.equal(p.degraded, true);
  const li = listTaskProjects(ws)[0];
  assert.equal(li.executionKind, "blocks");
  assert.equal(li.warningCount, 2);
  assert.equal(li.degraded, true);
});

test("04 missing plan + empty/absent blocks: kind=none; no-plan clean status stays warnings=[]/degraded=false (good-1 regression)", () => {
  const ws = tmpWs();
  writeTask(ws, "good-1", { status: validStatus({ title: "Good", percent: 48, blocks: [] }) });
  writeTask(ws, "good-2", { status: validStatus({ title: "Good2", percent: 48 }) });
  for (const id of ["good-1", "good-2"]) {
    const p = readTaskProject(ws, id);
    const v = p.executionView;
    assert.equal(v.kind, "none");
    assert.equal(v.source, null);
    assert.deepEqual(v.items, []);
    assert.deepEqual(v.blocks, []);
    assert.equal(v.planPercent, null);
    assert.equal(v.statusPercent, 48);
    assert.equal(v.consistency, null);
    assert.deepEqual(v.phases, []);
    assert.ok(v.warnings.some((w) => w.includes("暂无工作拆分明细")));
    assert.ok(v.warnings.some((w) => w.includes("进度仅来自 status.json")));
    assert.equal(v.degraded, true);
    assert.deepEqual(p.warnings, []);
    assert.equal(p.degraded, false);
  }
  for (const li of listTaskProjects(ws)) {
    assert.equal(li.executionKind, "none");
    assert.equal(li.planPercent, null);
    assert.equal(li.consistency, null);
    assert.equal(li.warningCount, 0);
    assert.equal(li.degraded, false);
  }
});

test("05 legacy plans: free-p2 93=93, sidebar-v2 100=100, legacy p1 single-phase keeps top-level warnings=[] (bom-task regression)", () => {
  const ws = tmpWs();
  writeTask(ws, "free-p2", { status: validStatus({ percent: 93 }), plan: freeP2Plan() });
  writeTask(ws, "sidebar-v2", { status: validStatus({ percent: 100 }), plan: sidebarV2Plan() });
  writeTask(ws, "bom-task", {
    status: validStatus({ percent: 30, blocks: [{ id: "A", state: "running", percent: 30, owner: "PM" }], futureField: { x: 1 } }),
    plan: { schemaVersion: 1, updated: "x", items: [{ id: "p1", title: "Phase", status: "running", pct: 10, children: [] }], extraTop: true },
  });

  const fp = readTaskProject(ws, "free-p2");
  assert.equal(fp.executionView.kind, "legacy-plan");
  assert.equal(fp.executionView.fixedThreePhases, false);
  assert.equal(fp.executionView.legacy, true);
  assert.deepEqual(fp.executionView.items.map((i) => i.id), ["phase1", "phase2"]);
  assert.equal(fp.executionView.planPercent, 93);
  assert.equal(fp.executionView.statusPercent, 93);
  assert.equal(fp.executionView.consistency.match, true);
  assert.equal(fp.executionView.consistency.direction, "equal");
  assert.ok(fp.executionView.warnings.some((w) => /^旧版计划：/.test(w)));
  assert.deepEqual(fp.warnings, []);
  assert.equal(fp.degraded, false);

  const sb = readTaskProject(ws, "sidebar-v2");
  assert.equal(sb.executionView.kind, "legacy-plan");
  assert.deepEqual(sb.executionView.items.map((i) => i.id), ["p1", "p2", "p3"]);
  assert.deepEqual(sb.executionView.items.map((i) => i.status), ["done", "done", "done"]);
  assert.equal(sb.executionView.planPercent, 100);
  assert.equal(sb.executionView.consistency.match, true);
  assert.equal(sb.executionView.consistency.direction, "equal");
  assert.ok(sb.executionView.warnings.some((w) => w.includes("已按子项推导为 done")));
  assert.deepEqual(sb.warnings, []);
  assert.equal(sb.degraded, false);

  const bom = readTaskProject(ws, "bom-task");
  assert.equal(bom.executionView.kind, "legacy-plan");
  assert.equal(bom.executionView.planPercent, 0);
  assert.equal(bom.executionView.statusPercent, 30);
  assert.equal(bom.executionView.consistency.direction, "status_higher");
  assert.equal(bom.executionView.consistency.match, false);
  assert.ok(bom.executionView.warnings.some((w) => /^旧版计划：/.test(w)));
  assert.deepEqual(bom.warnings, []);
  assert.equal(bom.degraded, false);
  assert.equal(bom.status.blocks[0].owner, "PM");
  assert.equal(bom.execution.extraTop, true);
  const bomList = listTaskProjects(ws).find((t) => t.id === "bom-task");
  assert.deepEqual(bomList.warnings, []);
  assert.equal(bomList.degraded, false);
  assert.equal(bomList.executionKind, "legacy-plan");
  assert.equal(bomList.warningCount, 0);
});

test("06 unusable plans/status degrade without throwing; warnings are sanitized and never echo raw secrets", () => {
  const ws = tmpWs();
  writeTask(ws, "plan-bad-json", { status: validStatus({ title: "BadPlan", percent: 70, blocks: [{ id: "A", state: "running", percent: 30 }] }), planRaw: "\uFEFF{\"secret-marker-xyz\": broken" });
  writeTask(ws, "plan-non-object", { status: validStatus({ title: "NonObj", percent: 20 }), planRaw: "[1,2,3]" });
  writeTask(ws, "plan-schema2", { status: validStatus({ title: "Schema2", percent: 20 }), plan: { schemaVersion: 2, items: [] } });
  writeTask(ws, "plan-items-missing", { status: validStatus({ title: "NoItems", percent: 20 }), plan: { schemaVersion: 1 } });
  writeTask(ws, "status-bad-json", { statusRaw: "\uFEFF{broken-secret-xyz", plan: cleanPlan() });
  writeTask(ws, "status-array", { statusRaw: "[1,2,3]" });

  const p1 = readTaskProject(ws, "plan-bad-json");
  assert.equal(p1.execution, null);
  assert.equal(p1.executionView.kind, "blocks");
  assert.equal(p1.executionView.blocks.length, 1);
  assert.ok(p1.warnings.some((w) => w.includes("execution-plan.json 无法解析")));
  assert.ok(p1.warnings.some((w) => w.includes("旧任务块视图")));
  assert.equal(p1.degraded, true);
  assert.ok(!JSON.stringify(p1.warnings).includes("secret-marker-xyz"));
  assert.ok(!JSON.stringify(p1.executionView.warnings).includes("secret-marker-xyz"));

  const p2 = readTaskProject(ws, "plan-non-object");
  assert.equal(p2.executionView.kind, "none");
  assert.ok(p2.warnings.some((w) => w.includes("不是 JSON 对象")));
  assert.equal(p2.degraded, true);

  const p3 = readTaskProject(ws, "plan-schema2");
  assert.equal(p3.executionView.kind, "none");
  assert.ok(p3.warnings.some((w) => w.includes("schemaVersion 不受支持")));

  const p4 = readTaskProject(ws, "plan-items-missing");
  assert.equal(p4.executionView.kind, "none");
  assert.ok(p4.warnings.some((w) => w.includes("缺少 items 数组")));

  const p5 = readTaskProject(ws, "status-bad-json");
  assert.equal(p5.status.title, "status-bad-json");
  assert.equal(p5.degraded, true);
  assert.ok(p5.warnings.some((w) => w.includes("status.json 无法解析")));
  assert.equal(p5.executionView.kind, "plan");
  assert.equal(p5.executionView.planPercent, 33);
  assert.equal(p5.executionView.statusPercent, null);
  assert.equal(p5.executionView.consistency, null);
  assert.ok(!JSON.stringify(p5.warnings).includes("broken-secret-xyz"));
  assert.ok(!JSON.stringify(p5.executionView.warnings).includes("broken-secret-xyz"));

  const p6 = readTaskProject(ws, "status-array");
  assert.equal(p6.status.percent, 0);
  assert.equal(p6.degraded, true);
  assert.ok(p6.warnings.some((w) => w.includes("不是 JSON 对象")));
  assert.equal(p6.executionView.statusPercent, null);
  assert.equal(p6.executionView.kind, "none");

  const list = listTaskProjects(ws);
  assert.equal(list.length, 6, "all broken tasks stay listed");
  for (const t of list) {
    assert.equal(typeof t.executionKind, "string");
    assert.ok(["plan", "legacy-plan", "blocks", "none"].includes(t.executionKind));
    assert.equal(typeof t.warningCount, "number");
    assert.equal(t.warningCount, t.warnings.length);
    assert.equal(t.degraded, t.warnings.length > 0);
  }
});

test("07 mystery plans: consistency carries explicit diff/direction for status_higher, plan_higher and rounding boundary", () => {
  const ws = tmpWs();
  const unifiedPlan = {
    schemaVersion: 1,
    items: [
      { id: "phase-1", type: "phase", title: "P1", status: "running", percent: 50, children: [taskNode("r1", 100), taskNode("r2", 50, "running")] },
      { id: "phase-2", type: "phase", title: "P2", status: "pending", percent: 0, placeholder: true, children: [] },
      { id: "phase-3", type: "phase", title: "P3", status: "pending", percent: 0, placeholder: true, children: [] },
    ],
  };
  writeTask(ws, "status-higher", { status: validStatus({ percent: 48 }), plan: unifiedPlan });
  const planHigher = {
    schemaVersion: 1,
    items: [
      { id: "phase-1", type: "phase", title: "P1", status: "done", percent: 100, children: [taskNode("a", 100)] },
      { id: "phase-2", type: "phase", title: "P2", status: "running", percent: 50, children: [taskNode("b", 50, "running")] },
      { id: "phase-3", type: "phase", title: "P3", status: "pending", percent: 0, placeholder: true, children: [] },
    ],
  };
  writeTask(ws, "plan-higher", { status: validStatus({ percent: 30 }), plan: planHigher });
  writeTask(ws, "equal-child", { status: validStatus({ percent: 33 }), plan: cleanPlan() });

  const a = readTaskProject(ws, "status-higher").executionView;
  assert.equal(a.planPercent, 25);
  assert.deepEqual({ statusPercent: a.consistency.statusPercent, planPercent: a.consistency.planPercent, diff: a.consistency.diff, match: a.consistency.match, direction: a.consistency.direction, statusHigher: a.consistency.statusHigher }, { statusPercent: 48, planPercent: 25, diff: 23, match: false, direction: "status_higher", statusHigher: true });
  assert.ok(a.consistency.text.includes("相差 23%"));
  assert.ok(a.consistency.text.includes("未自动改 status"));

  const b = readTaskProject(ws, "plan-higher").executionView;
  assert.equal(b.planPercent, 50);
  assert.deepEqual({ diff: b.consistency.diff, match: b.consistency.match, direction: b.consistency.direction, statusHigher: b.consistency.statusHigher }, { diff: -20, match: false, direction: "plan_higher", statusHigher: false });

  // rounding boundary: |diff| <= 0.5 is match=true, direction still follows the sign of diff
  const ws2 = tmpWs();
  writeTask(ws2, "boundary-up", { status: validStatus({ percent: 33.4 }), plan: cleanPlan() });
  writeTask(ws2, "boundary-down", { status: validStatus({ percent: 32.7 }), plan: cleanPlan() });
  const up = readTaskProject(ws2, "boundary-up").executionView.consistency;
  assert.deepEqual({ diff: up.diff, match: up.match, direction: up.direction, statusHigher: up.statusHigher }, { diff: 0.4, match: true, direction: "status_higher", statusHigher: true });
  const down = readTaskProject(ws2, "boundary-down").executionView.consistency;
  assert.deepEqual({ diff: down.diff, match: down.match, direction: down.direction, statusHigher: down.statusHigher }, { diff: -0.3, match: true, direction: "plan_higher", statusHigher: false });
  assert.equal(decorateConsistency(null), null);
  assert.equal(readTaskProject(ws2, "boundary-up").executionView.consistency.match, true);
});

test("08 dual status semantics: legacy status vs trimmed raw view vs top-level warnings", () => {
  const ws = tmpWs();
  writeTask(ws, "dual", {
    status: validStatus({
      title: "Dual", percent: "bad", needsDecision: "请确认范围",
      blockers: [{ code: "RESTART_REQUIRED", message: "需要重启" }], risks: "风险文本",
      blocks: ["legacy text", "another"],
    }),
  });
  const p = readTaskProject(ws, "dual");
  // legacy status field (normalizeStatusForRead semantics unchanged)
  assert.equal(p.status.percent, 0);
  assert.equal(p.status.needsDecision, undefined);
  assert.equal(Array.isArray(p.status.blockers), true);
  assert.equal(p.status.blockers[0].message, "需要重启");
  assert.equal(typeof p.status.risks, "string");
  assert.deepEqual(p.status.blocks, []);
  // executionView built from trimmed raw status (raw blocks + raw percent)
  assert.equal(p.executionView.kind, "blocks");
  assert.equal(p.executionView.blocks.length, 2);
  assert.equal(p.executionView.blocks[0].legacyText, true);
  assert.equal(p.executionView.statusPercent, null);
  assert.equal(p.executionView.consistency, null);
  assert.equal(/needsDecision|blockers|risks/.test(p.executionView.warnings.join("|")), false, "view warnings only describe fields the view consumes");
  assert.ok(p.executionView.warnings.some((w) => w.includes("status.percent 缺失或无效")));
  assert.ok(p.executionView.warnings.some((w) => w.includes("为字符串")));
  // top-level merged warnings: legacy diagnostics + data-class view warnings, deduped/redacted
  assert.equal(p.warnings.filter((w) => w.includes("status.percent 缺失或无效")).length, 1);
  assert.ok(p.warnings.some((w) => w.includes("status.needsDecision 不是数组")));
  assert.ok(p.warnings.some((w) => w.includes("status.blocks[0] 缺少有效 id")));
  assert.equal(p.warnings.some((w) => w.includes("已按单条展示")), false);
  assert.equal(p.warnings.some((w) => w.includes("为字符串")), false);
  assert.equal(p.degraded, true);

  // valid needsDecision string: legacy status drops it with warning, top-level stays legacy-compatible
  writeTask(ws, "nd-string", { status: validStatus({ title: "ND", percent: 50, needsDecision: "确认", blocks: [{ id: "A", state: "done", percent: 100 }] }) });
  const q = readTaskProject(ws, "nd-string");
  assert.equal(q.status.needsDecision, undefined);
  assert.deepEqual(q.warnings, ["status.needsDecision 不是数组，已忽略"]);
  assert.equal(q.degraded, true);
  assert.equal(q.executionView.kind, "blocks");
  assert.equal(/needsDecision/.test(q.executionView.warnings.join("|")), false);
});

test("09 warnings sanitize/dedupe/redact/length/cap and degraded invariants", () => {
  const out = sanitizeWarnings(["重复", "重复", " token: secret123 ", "Authorization: Bearer abcdef", "sk-secret1234567890", 42, "", "  "]);
  assert.equal(out.length, 5);
  assert.ok(out.includes("重复"));
  assert.ok(out.includes("token: [REDACTED]"));
  assert.ok(out.includes("Authorization: Bearer [REDACTED]"));
  assert.ok(out.includes("[REDACTED_API_KEY]"));
  assert.ok(out.includes("42"));
  assert.ok(!out.join("|").includes("secret123"));
  assert.ok(!out.join("|").includes("abcdef"));
  assert.ok(!out.join("|").includes("sk-secret1234567890"));

  // secret-like plan id and long id: never echo token, cap single warning length at 300
  const ws = tmpWs();
  const secretPlan = {
    schemaVersion: 1,
    items: [
      { id: "phase-1", type: "phase", title: "P1", status: "running", percent: 50, children: [taskNode("sk-secret1234567890", "x", "weird"), taskNode("ok", 100)] },
      { id: "phase-2", type: "phase", title: "P2", status: "pending", percent: 0, placeholder: true, children: [] },
      { id: "phase-3", type: "phase", title: "P3", status: "pending", percent: 0, placeholder: true, children: [] },
    ],
  };
  writeTask(ws, "secret-plan", { status: validStatus({ percent: 33 }), plan: secretPlan });
  const p = readTaskProject(ws, "secret-plan");
  const joined = p.warnings.concat(p.executionView.warnings).join("|");
  assert.ok(!joined.includes("sk-secret1234567890"), "raw secret-like id must not appear in warnings");
  assert.ok(joined.includes("[REDACTED_API_KEY]"));
  assert.equal(p.degraded, true);
  assert.equal(p.executionView.degraded, true);

  const longId = "a".repeat(400);
  const longPlan = { schemaVersion: 1, items: [{ id: "phase-1", type: "phase", title: "P1", status: "running", percent: 50, children: [taskNode(longId, "x"), taskNode("ok", 100)] }] };
  writeTask(ws, "long-id", { status: validStatus({ percent: 33 }), plan: longPlan });
  const lp = readTaskProject(ws, "long-id");
  for (const w of lp.warnings.concat(lp.executionView.warnings)) assert.ok(w.length <= 301, "warning too long: " + w.length);
  assert.ok(lp.warnings.some((w) => w.endsWith("…")));

  // 100 broken log lines -> top-level warnings capped at 40 + one omission notice (41), unique
  const dirCap = writeTask(ws, "cap-log", { status: validStatus({ percent: 33, blocks: [{ id: "A", state: "done", percent: 100 }] }) });
  fs.writeFileSync(path.join(dirCap, "PROJECT-LOG.jsonl"), Array.from({ length: 100 }, () => "{bad").join("\n"), "utf8");
  const cp = readTaskProject(ws, "cap-log");
  assert.equal(cp.warnings.length, 41);
  assert.ok(cp.warnings[40].includes("另有 60 条诊断已省略"));
  assert.equal(new Set(cp.warnings).size, cp.warnings.length);
  assert.equal(cp.degraded, true);

  // 100 bad plan child entries -> executionView.warnings sanitized/capped (<=41) and top-level capped
  const badChildrenPlan = { schemaVersion: 1, items: [{ id: "phase-1", type: "phase", title: "P1", status: "running", percent: 0, children: Array.from({ length: 100 }, () => "not-an-object") }] };
  writeTask(ws, "cap-plan", { status: validStatus({ percent: 33 }), plan: badChildrenPlan });
  const pp = readTaskProject(ws, "cap-plan");
  assert.ok(pp.executionView.warnings.length <= 41);
  assert.ok(pp.executionView.warnings[pp.executionView.warnings.length - 1].includes("已省略"));
  assert.ok(pp.warnings.length <= 41);
  assert.equal(new Set(pp.warnings).size, pp.warnings.length);
  assert.equal(pp.degraded, pp.warnings.length > 0);
  assert.equal(pp.executionView.degraded, pp.executionView.warnings.length > 0);
  const capList = listTaskProjects(ws).find((t) => t.id === "cap-plan");
  assert.equal(capList.warningCount, capList.warnings.length);
});

test("10 listTaskProjects mixed 5 tasks never throws and adds light fields; safeBuildExecutionView fallback is complete", () => {
  const ws = tmpWs();
  writeTask(ws, "t-clean", { status: validStatus({ title: "Clean", percent: 33, updated: "2026-12-29T10:00:00+08:00" }), plan: cleanPlan() });
  writeTask(ws, "t-blocks", { status: validStatus({ title: "Blocks", percent: 95, updated: "2026-12-29T11:00:00+08:00", blocks: [{ id: "A", state: "done", percent: 100 }, { id: "B", state: "pending", percent: 50 }] }) });
  writeTask(ws, "t-legacy", { status: validStatus({ title: "Legacy", percent: 93, updated: "2026-12-29T12:00:00+08:00" }), plan: freeP2Plan() });
  writeTask(ws, "t-badplan", { status: validStatus({ title: "BadPlan", percent: 70, updated: "2026-12-29T13:00:00+08:00", blocks: [{ id: "A", state: "running", percent: 30 }] }), planRaw: "{broken" });
  writeTask(ws, "t-badstatus", { statusRaw: "\uFEFF{broken" });

  const list = listTaskProjects(ws);
  assert.equal(list.length, 5);
  const byId = Object.fromEntries(list.map((t) => [t.id, t]));
  assert.deepEqual(Object.keys(byId).sort(), ["t-badplan", "t-badstatus", "t-blocks", "t-clean", "t-legacy"]);
  for (const t of list) {
    for (const k of ["id", "title", "stage", "percent", "updated", "mtimeMs", "warnings", "degraded", "executionKind", "planPercent", "consistency", "warningCount"]) assert.ok(k in t, `${t.id} missing ${k}`);
    assert.equal(t.degraded, t.warnings.length > 0);
    assert.equal(t.warningCount, t.warnings.length);
  }
  assert.equal(byId["t-clean"].executionKind, "plan");
  assert.equal(byId["t-clean"].planPercent, 33);
  assert.equal(byId["t-clean"].consistency.direction, "equal");
  assert.equal(byId["t-clean"].warningCount, 0);
  assert.equal(byId["t-blocks"].executionKind, "blocks");
  assert.equal(byId["t-blocks"].planPercent, null);
  assert.equal(byId["t-blocks"].consistency, null);
  assert.equal(byId["t-blocks"].warningCount, 0);
  assert.equal(byId["t-blocks"].degraded, false);
  assert.equal(byId["t-legacy"].executionKind, "legacy-plan");
  assert.equal(byId["t-legacy"].planPercent, 93);
  assert.equal(byId["t-legacy"].consistency.match, true);
  assert.equal(byId["t-legacy"].warningCount, 0);
  assert.equal(byId["t-badplan"].executionKind, "blocks");
  assert.equal(byId["t-badplan"].consistency, null);
  assert.equal(byId["t-badplan"].warningCount, 1);
  assert.equal(byId["t-badplan"].degraded, true);
  assert.equal(byId["t-badplan"].warnings.some((w) => w.includes("execution-plan.json 无法解析")), true);
  assert.equal(byId["t-badstatus"].executionKind, "none");
  assert.equal(byId["t-badstatus"].planPercent, null);
  assert.equal(byId["t-badstatus"].consistency, null);
  assert.equal(byId["t-badstatus"].warningCount, 2);
  assert.equal(byId["t-badstatus"].degraded, true);
  // sorted by updated desc, mtime desc
  const sorted = [...list].sort((a, b) => (b.updated ?? "").localeCompare(a.updated ?? "") || b.mtimeMs - a.mtimeMs);
  assert.deepEqual(list.map((t) => t.id), sorted.map((t) => t.id));

  // safeBuildExecutionView exception fallback: complete 14-key view, fixed warning, degraded
  const evil = {};
  Object.defineProperty(evil, "items", { get() { throw new Error("boom"); } });
  const fb = safeBuildExecutionView(evil, null, {});
  assert.deepEqual(Object.keys(fb).sort(), VIEW_KEYS);
  assert.equal(fb.schemaVersion, 1);
  assert.equal(fb.kind, "none");
  assert.equal(fb.source, null);
  assert.equal(fb.fixedThreePhases, false);
  assert.equal(fb.legacy, false);
  assert.deepEqual(fb.items, []);
  assert.deepEqual(fb.blocks, []);
  assert.equal(fb.planPercent, null);
  assert.equal(fb.statusPercent, null);
  assert.equal(fb.consistency, null);
  assert.deepEqual(fb.phases, []);
  assert.equal(fb.planExtra, null);
  assert.equal(fb.warnings.length, 1);
  assert.match(fb.warnings[0], /展示兼容视图生成异常/);
  assert.equal(fb.degraded, true);
  assert.equal(decorateConsistency(null), null);
});

test("11 read-only: listTaskProjects/readTaskProject never modify or create files in the temp workspace", () => {
  const ws = tmpWs("prw-display-ro-");
  const cleanDir = writeTask(ws, "ro-clean", { status: validStatus({ percent: 33, title: "RO" }), plan: cleanPlan() });
  const blocksDir = writeTask(ws, "ro-blocks", { status: validStatus({ percent: 95, blocks: ["s1", "s2"] }) });
  // add BOM + CRLF status/plan and a log file
  fs.writeFileSync(path.join(cleanDir, "status.json"), "\uFEFF" + JSON.stringify(validStatus({ percent: 33, title: "RO" }), null, 2).replace(/\n/g, "\r\n") + "\r\n", "utf8");
  fs.writeFileSync(path.join(blocksDir, "PROJECT-LOG.jsonl"), "\uFEFF{\"ts\":\"t\",\"actor\":\"Lead\",\"type\":\"note\",\"message\":\"one\"}\r\n{broken\r\n", "utf8");
  writeTask(ws, "ro-bad", { statusRaw: "\uFEFF{broken" });
  writeTask(ws, "ro-legacy", { status: validStatus({ percent: 93 }), plan: freeP2Plan() });
  const before = walkFiles(ws);
  const snapshot = JSON.stringify(before);
  listTaskProjects(ws);
  for (const id of ["ro-clean", "ro-blocks", "ro-bad", "ro-legacy"]) readTaskProject(ws, id);
  const after = walkFiles(ws);
  assert.deepEqual(after, before);
  assert.equal(JSON.stringify(after), snapshot);
});

const realManifest = process.env.PRW_DISPLAY_REAL_MANIFEST;
test("12 real task dirs read-only check (opt-in via PRW_DISPLAY_REAL_MANIFEST)", { skip: realManifest ? false : "PRW_DISPLAY_REAL_MANIFEST not set" }, () => {
  const entries = JSON.parse(realManifest);
  assert.ok(Array.isArray(entries) && entries.length > 0, "manifest must be a non-empty JSON array");
  const filesOf = (dir) => ["status.json", "progress-table.json", "execution-plan.json"].map((f) => {
    const p = path.join(dir, f);
    try { return { f, exists: true, sha: sha(fs.readFileSync(p)), mtimeMs: fs.statSync(p).mtimeMs }; }
    catch { return { f, exists: false }; }
  });
  for (const e of entries) {
    const dir = path.join(e.workspace, ".dsh", "tasks", e.id);
    const before = filesOf(dir);
    const p = readTaskProject(e.workspace, e.id);
    assert.equal(p.executionView.kind, e.kind, e.id + " kind");
    assert.equal(p.executionView.planPercent, e.planPercent, e.id + " planPercent");
    assert.equal(p.executionView.statusPercent, e.statusPercent, e.id + " statusPercent");
    const li = listTaskProjects(e.workspace).find((t) => t.id === e.id);
    assert.ok(li, e.id + " listed");
    assert.equal(li.executionKind, e.kind, e.id + " list executionKind");
    const after = filesOf(dir);
    assert.deepEqual(after, before, e.id + " task files must stay unchanged");
  }
});
