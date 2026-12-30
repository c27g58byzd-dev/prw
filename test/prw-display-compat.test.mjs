// PM-34b: unit tests for lib/prw-display-compat.mjs (pure display normalization, zero fs writes).
// In-memory fixtures + temp-dir read-only check only; never touches real task directories.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import {
  DISPLAY_VIEW_SCHEMA_VERSION, stripJsonText, parseJsonText,
  normalizeBlocks, normalizeStatusFields, normalizeExecutionNodes,
  deriveViewPercent, buildConsistency, buildExecutionView, capWarnings,
} from "../lib/prw-display-compat.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LIB_FILE = path.join(HERE, "..", "lib", "prw-display-compat.mjs");
const sha = (buf) => crypto.createHash("sha256").update(buf).digest("hex");
const statusBase = (extra = {}) => ({ title: "演示任务", stage: "demo", percent: 50, updated: "2026-12-29T21:00:00+08:00", ...extra });
const phase = (id, extra = {}) => ({ id, type: "phase", title: `阶段 ${id}`, status: "pending", percent: 0, placeholder: false, children: [], ...extra });
const task = (id, percent, status = "done", extra = {}) => ({ id, type: "task", title: `任务 ${id}`, percent, status, step: `${id} 步骤`, ...extra });
const group = (id, children, extra = {}) => ({ id, type: "group", title: `分组 ${id}`, mode: "parallel", brief: "简报", children, ...extra });
const hasWarn = (view, text) => view.warnings.some((w) => w.includes(text));

test("01 parseJsonText: BOM + CRLF + surrounding whitespace (string and Buffer) is tolerated", () => {
  const text = "\uFEFF  {\r\n  \"title\": \"含回车\",\r\n  \"items\": []\r\n}\r\n";
  assert.deepEqual(stripJsonText("\uFEFF\uFEFF  abc\r\n"), "abc");
  assert.deepEqual(parseJsonText(text), { ok: true, value: { title: "含回车", items: [] } });
  const buf = Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from('{\r\n "a": 1\r\n}\r\n', "utf8")]);
  assert.deepEqual(parseJsonText(buf), { ok: true, value: { a: 1 } });
});

test("02 parseJsonText: malformed JSON gives sanitized line/column error without echoing raw content", () => {
  const posBad = '{"a": 1\n "b": 2}';
  const withPos = parseJsonText(posBad);
  assert.equal(withPos.ok, false);
  assert.match(withPos.error, /第 2 行第 2 列/);
  // Node 24 may omit "position N" (and echo raw text) for some syntax errors: never echo raw content either way.
  const bad = '{"secret":"sk-do-not-echo",\n "x": }';
  const r = parseJsonText(bad);
  assert.equal(r.ok, false);
  assert.match(r.error, /^JSON 解析失败/);
  assert.equal(r.error.includes("sk-do-not-echo"), false);
  assert.equal(r.error.includes('"x"'), false);
});

test("03 parseJsonText: empty/whitespace/BOM-only text -> explicit error", () => {
  for (const raw of ["", "   ", "\uFEFF\r\n  "]) {
    const r = parseJsonText(raw);
    assert.equal(r.ok, false);
    assert.equal(r.error, "JSON 内容为空");
  }
});

test("04 normalizeStatusFields: string needsDecision/blockers/risks -> single-item arrays; object entries -> text", () => {
  const n = normalizeStatusFields(statusBase({
    needsDecision: "请确认范围",
    blockers: ["真实 token 未放行", { code: "RESTART_REQUIRED", message: "需要重启 DSH" }],
    risks: [{ text: "旧数据可能不一致", evidence: "e.json" }, 123],
  }));
  assert.deepEqual(n.status.needsDecision, ["请确认范围"]);
  assert.deepEqual(n.status.blockers, ["真实 token 未放行", "需要重启 DSH"]);
  assert.deepEqual(n.status.risks, ["旧数据可能不一致"]);
  assert.ok(n.warnings.some((w) => w.includes("status.needsDecision 是字符串")));
  assert.ok(n.warnings.some((w) => w.includes("status.blockers 含非字符串条目")));
  assert.ok(n.warnings.some((w) => w.includes("status.risks 含无法展示的条目")));
  // wrong non-array/non-string type -> ignored with warning
  const n2 = normalizeStatusFields(statusBase({ needsDecision: { a: 1 }, blockers: 5 }));
  assert.equal(n2.status.needsDecision, undefined);
  assert.equal(n2.status.blockers, undefined);
  assert.ok(n2.warnings.some((w) => w.includes("status.needsDecision 不是数组")));
});

test("05 normalizeStatusFields: missing/invalid title/stage/percent and non-object fallback", () => {
  const n = normalizeStatusFields({ title: "  ", stage: 7 }, { id: "task-x" });
  assert.equal(n.status.title, "task-x");
  assert.equal(n.status.stage, "unknown");
  assert.equal(n.status.percent, 0);
  assert.equal(n.percentValid, false);
  assert.equal(n.degraded, true);
  assert.ok(n.warnings.some((w) => w.includes("status.title")));
  const bad = normalizeStatusFields(null, { id: "task-y" });
  assert.equal(bad.status.title, "task-y");
  assert.equal(bad.percentValid, false);
  assert.ok(bad.warnings.some((w) => w.includes("不是 JSON 对象")));
  const ok = normalizeStatusFields(statusBase({ percent: 0 }));
  assert.equal(ok.percentValid, true);
  assert.equal(ok.degraded, false);
});

test("06 normalizeBlocks: object blocks keep title/note/owner and get state/percent normalization", () => {
  const r = normalizeBlocks([
    { id: "b1", state: "done", percent: 100, owner: "PM", note: "有备注" },
    { id: "b2", title: "自定义标题", state: 5, percent: "88" },
    { state: "done" },
    "string-row",
  ]);
  assert.equal(r.blocks.length, 3);
  assert.deepEqual(r.blocks[0], { id: "b1", title: "b1", state: "done", percent: 100, owner: "PM", note: "有备注" });
  assert.equal(r.blocks[1].title, "自定义标题");
  assert.equal(r.blocks[1].state, "unknown");
  assert.equal(r.blocks[1].percent, null);
  assert.equal(r.blocks[2].id, "legacy-4"); // id keeps original array index (1-based)
  assert.equal(r.blocks[2].legacyText, true);
  assert.ok(r.warnings.some((w) => w.includes("缺少有效 id")));
  assert.ok(r.warnings.some((w) => w.includes("state 缺失或无效")));
  assert.ok(r.warnings.some((w) => w.includes("percent 无效")));
});

test("07 normalizeBlocks: string array -> legacy text rows with no fabricated progress", () => {
  const r = normalizeBlocks(["真实安装/启用未放行", "  ", "E1/完整 F 矩阵不做"]);
  assert.equal(r.blocks.length, 2);
  assert.deepEqual(r.blocks[0], { id: "legacy-1", title: "真实安装/启用未放行", state: "unknown", percent: null, legacyText: true });
  assert.equal(r.blocks[1].id, "legacy-3");
  assert.ok(r.warnings.some((w) => w.includes("status.blocks[0] 为字符串")));
  assert.ok(r.warnings.some((w) => w.includes("status.blocks[1] 为空字符串")));
});

test("08 normalizeBlocks: undefined/empty -> [], non-array -> warning + []", () => {
  assert.deepEqual(normalizeBlocks(undefined), { blocks: [], warnings: [] });
  assert.deepEqual(normalizeBlocks([]), { blocks: [], warnings: [] });
  const r = normalizeBlocks({ id: "x" });
  assert.deepEqual(r.blocks, []);
  assert.ok(r.warnings[0].includes("不是数组"));
});

test("09 buildExecutionView: missing plan + object blocks -> kind=blocks, no phases, planPercent=null, statusPercent kept", () => {
  const status = statusBase({
    percent: 95,
    blocks: [
      { id: "roundtable", state: "done", percent: 100 }, { id: "prw-plan-gate", state: "done", percent: 100 },
      { id: "implementation", state: "done", percent: 100 }, { id: "artifact-review", state: "done", percent: 100 },
      { id: "wh-verification", state: "done", percent: 100 }, { id: "v6-real-profile", state: "pending", percent: 50 },
      { id: "lead-acceptance", state: "done", percent: 100, note: "V1–V5 PASS" },
    ],
  });
  const v = buildExecutionView(null, status);
  assert.equal(v.schemaVersion, DISPLAY_VIEW_SCHEMA_VERSION);
  assert.equal(v.kind, "blocks");
  assert.equal(v.source, "status.blocks");
  assert.equal(v.items.length, 0);
  assert.equal(v.blocks.length, 7);
  assert.equal(v.planPercent, null);
  assert.equal(v.statusPercent, 95);
  assert.equal(v.consistency, null);
  assert.equal(v.fixedThreePhases, false);
  assert.ok(hasWarn(v, "非阶段计划"));
  assert.equal(v.items.some((i) => /^phase-/.test(String(i.id))), false);
  assert.equal(v.blocks[0].title, "roundtable");
});

test("10 buildExecutionView: missing plan + string blocks -> legacy rows, never dropped", () => {
  const v = buildExecutionView(null, statusBase({ percent: 100, blocks: ["真实安装/启用/真实 GitHub/token/live 未放行", "E1/归档/空白恢复/完整 F 矩阵/Phase 2 不做"] }));
  assert.equal(v.kind, "blocks");
  assert.equal(v.items.length, 0);
  assert.equal(v.blocks.length, 2);
  assert.equal(v.blocks[0].legacyText, true);
  assert.equal(v.blocks[0].state, "unknown");
  assert.equal(v.blocks[0].percent, null);
  assert.equal(v.blocks[1].title, "E1/归档/空白恢复/完整 F 矩阵/Phase 2 不做");
  assert.equal(v.planPercent, null);
  assert.equal(v.statusPercent, 100);
  assert.ok(hasWarn(v, "为字符串"));
});

test("11 buildExecutionView: missing plan + empty blocks -> kind=none, honest status-only view", () => {
  const v = buildExecutionView(null, { title: "全媒体运营师考试系统 v7", stage: "v7-in-progress", percent: 88, blocks: [] });
  assert.equal(v.kind, "none");
  assert.equal(v.source, null);
  assert.equal(v.items.length, 0);
  assert.deepEqual(v.blocks, []);
  assert.equal(v.planPercent, null);
  assert.equal(v.statusPercent, 88);
  assert.equal(v.consistency, null);
  assert.ok(hasWarn(v, "暂无工作拆分明细"));
});

test("12 legacy plan (free-p2 shape: phase1/phase2) -> kind=legacy-plan, ids kept, planPercent=93 matches status", () => {
  const plan = {
    schemaVersion: 1, updated: "2026-12-29T20:00:00+08:00",
    items: [
      phase("phase1", {
        title: "P2-A", status: "done",
        children: [group("g-backend", [task("p2a-1", 100), task("p2a-2", 100)]), task("p2a-3", 100), task("p2a-4", 100), task("p2a-5", 100)],
      }),
      phase("phase2", {
        title: "真实 E2E + P2-B", status: "running",
        children: [task("p2b-1", 100), task("p2b-2", 100), task("p2b-3", 100), task("p2b-4", 100), task("p2b-5", 100), task("p2b-6", 100), task("p2b-7", 0, "pending")],
      }),
    ],
  };
  const v = buildExecutionView(plan, statusBase({ percent: 93 }));
  assert.equal(v.kind, "legacy-plan");
  assert.equal(v.fixedThreePhases, false);
  assert.equal(v.legacy, true);
  assert.deepEqual(v.items.map((i) => i.id), ["phase1", "phase2"]);
  assert.equal(v.planPercent, 93);
  assert.equal(v.statusPercent, 93);
  assert.equal(v.consistency.match, true);
  assert.equal(v.consistency.diff, 0);
  assert.ok(hasWarn(v, "旧版计划"));
});

test("13 legacy plan (sidebar-v2 shape: p1/p2/p3, phases lack status/percent) -> status derived from children", () => {
  const plan = {
    schemaVersion: 1,
    items: [
      { id: "p1", type: "phase", title: "方案与对齐", children: [task("1", 100), task("2", 100)] },
      { id: "p2", type: "phase", title: "实现", children: [group("g1", [task("3", 100)]), group("g2", [task("7", 100)]), group("g3", [task("9", 100)])] },
      { id: "p3", type: "phase", title: "验收", children: [task("11", 100), task("12", 100), task("13", 100)] },
    ],
  };
  const v = buildExecutionView(plan, statusBase({ percent: 100 }));
  assert.equal(v.kind, "legacy-plan");
  assert.deepEqual(v.items.map((i) => i.id), ["p1", "p2", "p3"]);
  assert.deepEqual(v.items.map((i) => i.status), ["done", "done", "done"]);
  assert.equal(v.planPercent, 100);
  assert.equal(v.consistency.match, true);
  assert.ok(hasWarn(v, "旧版计划"));
  assert.ok(hasWarn(v, "status 缺失或无效，已按子项推导为 done"));
  assert.equal(v.items[1].children[0].children[0].id, "3");
});

test("14 fixed 3-phase plan with groups: planPercent=57 (groups counted) vs status 100 -> mismatch diff 43", () => {
  const plan = {
    schemaVersion: 1,
    items: [
      phase("phase-1", { status: "done", percent: 100, children: [task("r1", 100), task("r2", 100), task("r3", 100)] }),
      phase("phase-2", {
        status: "running", percent: 50,
        children: [
          task("r4", 100), task("r5", 0, "running"),
          group("r6", [task("r6-1", 100), task("r6-2", 100), task("r6-3", 100)], { mode: "serial", status: "done", percent: 100 }),
          group("r7", [task("r7-1", 100), task("r7-2", 100), task("r7-3", 100), task("r7-4", 100)], { status: "done", percent: 100 }),
          group("r8", [task("r8-1", 0, "pending"), task("r8-2", 100), task("r8-3", 100), task("r8-4", 0, "waiting")], { status: "running", percent: 50 }),
        ],
      }),
      phase("phase-3", { status: "pending", percent: 0, placeholder: true }),
    ],
  };
  const v = buildExecutionView(plan, statusBase({ percent: 100 }));
  assert.equal(v.kind, "plan");
  assert.equal(v.fixedThreePhases, true);
  assert.equal(v.legacy, false);
  assert.equal(v.planPercent, 57);
  assert.deepEqual(v.phases.map((p) => p.percent), [100, 70, 0]);
  assert.equal(v.items[1].children[4].status, "waiting"); // group E derived from children
  assert.equal(v.statusPercent, 100);
  assert.equal(v.consistency.match, false);
  assert.equal(v.consistency.diff, 43);
  assert.ok(v.consistency.text.includes("相差 43%"));
  assert.ok(hasWarn(v, "原 percent=50 与子项派生=70 不一致"));
  assert.ok(hasWarn(v, "原 status=running 与子项派生=waiting 不一致"));
});

test("15 fixed plan (unified shape): phase percent 50 vs children mean 75 -> derived 75, overall 25 vs status 48", () => {
  const plan = {
    schemaVersion: 1,
    items: [
      phase("phase-1", { status: "running", percent: 50, children: [task("r1", 100), task("r2", 50, "running")] }),
      phase("phase-2", { status: "pending", percent: 0, placeholder: true }),
      phase("phase-3", { status: "pending", percent: 0, placeholder: true }),
    ],
  };
  const v = buildExecutionView(plan, statusBase({ percent: 48 }));
  assert.equal(v.kind, "plan");
  assert.equal(v.planPercent, 25);
  assert.deepEqual(v.phases.map((p) => p.percent), [75, 0, 0]);
  assert.equal(v.consistency.match, false);
  assert.equal(v.consistency.diff, 23);
  assert.ok(hasWarn(v, "原 percent=50 与子项派生=75 不一致"));
});

test("16 unknown extra fields preserved: nodes keep chairs/waitingFor/custom; top-level plan fields -> planExtra", () => {
  const plan = {
    schemaVersion: 1, updated: "2026-12-29T21:00:00+08:00", chairs: ["方案席", "成本"], owner: "Lead",
    items: [
      phase("phase-1", {
        chairs: ["方案席"], children: [
          task("r1", 100, "done", { waitingFor: "r0", custom: { x: 1 } }),
          group("g1", [task("g1-1", 100)], { chairs: ["任务划分席"] }),
        ],
      }),
      phase("phase-2", { status: "pending", percent: 0, placeholder: true }),
      phase("phase-3", { status: "pending", percent: 0, placeholder: true }),
    ],
  };
  const snapshot = JSON.stringify(plan);
  const v = buildExecutionView(plan, statusBase({ percent: 33 }));
  assert.equal(JSON.stringify(plan), snapshot, "input plan must not be mutated");
  assert.deepEqual(v.items[0].chairs, ["方案席"]);
  assert.equal(v.items[0].children[0].waitingFor, "r0");
  assert.deepEqual(v.items[0].children[0].custom, { x: 1 });
  assert.deepEqual(v.items[0].children[1].chairs, ["任务划分席"]);
  assert.deepEqual(v.planExtra, { chairs: ["方案席", "成本"], owner: "Lead" });
});

test("17 invalid node shapes never throw: null/string children, string percent, bad status, group with non-array children", () => {
  const plan = {
    schemaVersion: 1,
    items: [
      null, "not-an-object",
      {
        id: "phase-1", title: "坏节点夹具", children: [
          null, "str",
          { title: "no id", percent: "88", status: "weird" },
          { type: "group", title: "G", children: "oops" },
        ],
      },
    ],
  };
  const snapshot = JSON.stringify(plan);
  let v;
  assert.doesNotThrow(() => { v = buildExecutionView(plan, statusBase({ percent: 0 })); });
  assert.equal(JSON.stringify(plan), snapshot, "input plan must not be mutated");
  assert.equal(v.kind, "legacy-plan");
  assert.equal(v.items.length, 1);
  const kids = v.items[0].children;
  assert.equal(kids.length, 2);
  assert.equal(kids[0].id, "auto-phase-1-t3");
  assert.equal(kids[0].title, "no id");
  assert.equal(kids[0].percent, 0);
  assert.equal(kids[0].percentKnown, false);
  assert.equal(kids[0].status, "pending");
  assert.equal(kids[1].id, "auto-phase-1-g4");
  assert.equal(kids[1].mode, "serial");
  assert.equal(kids[1].brief, "");
  assert.deepEqual(kids[1].children, []);
  assert.equal(kids[1].status, "pending");
  assert.equal(v.planPercent, 0);
  assert.ok(hasWarn(v, "execution.items[0] 不是对象"));
  assert.ok(hasWarn(v, "第 1 个子项不是对象"));
  assert.ok(hasWarn(v, "percent 缺失或无效"));
  assert.ok(hasWarn(v, "status 缺失或无效"));
  assert.ok(hasWarn(v, "mode 缺失或无效"));
  assert.ok(hasWarn(v, "缺少有效 brief"));
  assert.ok(hasWarn(v, "children 缺失或不是数组"));
});

test("18 group missing brief/rowId: defaults + synthetic ids + warnings; child rowId accepted as id", () => {
  const plan = {
    schemaVersion: 1,
    items: [
      phase("phase-1"), 
      phase("phase-2", {
        status: "running", percent: 50,
        children: [{
          id: "g1", type: "group", title: "并行组",
          children: [
            { type: "task", title: "无 id 子任务", status: "done", percent: 100, step: "完成" },
            { rowId: "row-2", type: "task", title: "用 rowId", status: "pending", percent: 0, step: "待开始" },
          ],
        }],
      }),
      phase("phase-3"),
    ],
  };
  const v = buildExecutionView(plan, statusBase({ percent: 33 }));
  assert.equal(v.kind, "plan");
  const g = v.items[1].children[0];
  assert.equal(g.mode, "serial");
  assert.equal(g.brief, "");
  assert.equal(g.children[0].id, "auto-phase-2-g1-t1");
  assert.equal(g.children[1].id, "row-2");
  assert.ok(hasWarn(v, "缺少有效 brief"));
  assert.ok(hasWarn(v, "任务缺少 id"));
  assert.equal(v.planPercent, 17); // (0 + 50 + 0)/3 = 16.67 -> 17
});

test("19 duplicate phase ids and non-fixed phases -> legacy-plan + warning, no throw", () => {
  const v = buildExecutionView({ schemaVersion: 1, items: [{ id: "phase-1", children: [] }, { id: "phase-1", children: [] }] }, statusBase());
  assert.equal(v.kind, "legacy-plan");
  assert.ok(hasWarn(v, "阶段 id 重复：phase-1"));
  assert.equal(v.fixedThreePhases, false);
});

test("20 unusable plan shapes (non-object/unsupported schemaVersion/items not array) fall back to blocks or none with warnings", () => {
  const st = statusBase({ percent: 70, blocks: [{ id: "b1", state: "done", percent: 100 }] });
  const v1 = buildExecutionView("not-json-object", st);
  assert.equal(v1.kind, "blocks");
  assert.ok(hasWarn(v1, "不是 JSON 对象"));
  const v2 = buildExecutionView({ schemaVersion: 99, items: [] }, st);
  assert.equal(v2.kind, "blocks");
  assert.ok(hasWarn(v2, "schemaVersion=99 不受支持"));
  const v3 = buildExecutionView({ schemaVersion: 1 }, st);
  assert.equal(v3.kind, "blocks");
  assert.ok(hasWarn(v3, "缺少 items 数组"));
  const v4 = buildExecutionView({ schemaVersion: 1, items: [null, "x"] }, statusBase({ percent: 10 }));
  assert.equal(v4.kind, "none");
  assert.ok(hasWarn(v4, "无有效阶段项"));
});

test("21 no-fabrication invariant: every blocks/none view has items=[], no phase-*, planPercent=null, consistency=null", () => {
  const cases = [
    [null, statusBase({ percent: 88, blocks: [] })],
    [null, statusBase({ percent: 95, blocks: [{ id: "a", state: "done", percent: 100 }] })],
    [null, statusBase({ percent: 100, blocks: ["text row"] })],
    [{ schemaVersion: 2, items: [] }, statusBase({ percent: 40, blocks: [{ id: "a", state: "running", percent: 30 }] })],
  ];
  for (const [plan, st] of cases) {
    const v = buildExecutionView(plan, st);
    assert.ok(["blocks", "none"].includes(v.kind));
    assert.deepEqual(v.items, []);
    assert.equal(v.items.some((i) => /^phase-\d$/.test(String(i.id))), false);
    assert.equal(v.planPercent, null);
    assert.equal(v.consistency, null);
    assert.equal(v.statusPercent, st.percent);
    assert.equal(v.phases.length, 0);
    assert.equal(v.degraded, true);
  }
});

test("22 deriveViewPercent contract: leaf rounding, group mean, phase mean, overall rounding", () => {
  const nodes = normalizeExecutionNodes([
    phase("phase-1", { status: "running", percent: 50, children: [task("a", 100), task("b", 53.33, "done")] }),
    phase("phase-2", { status: "running", percent: 50, children: [group("g", [task("c", 100), task("d", 0, "pending")]), task("e", 60, "running")] }),
    phase("phase-3", { status: "pending", percent: 0, placeholder: true }),
  ]);
  const d = deriveViewPercent(nodes.items);
  assert.deepEqual(d.phases.map((p) => p.percent), [77, 55, 0]);
  assert.equal(d.overall, 44);
  assert.equal(nodes.items[0].children[1].percent, 53);
  assert.equal(nodes.items[1].children[0].percent, 50);
  assert.equal(nodes.items[1].percent, 55);
  assert.deepEqual(deriveViewPercent([]), { overall: 0, phases: [] });
  assert.deepEqual(deriveViewPercent(null), { overall: 0, phases: [] });
});

test("23 buildConsistency: equal/rounding-tolerance/mismatch/missing values", () => {
  assert.equal(buildConsistency(93, 93).match, true);
  assert.equal(buildConsistency(93, 93).diff, 0);
  assert.equal(buildConsistency(null, 93), null);
  assert.equal(buildConsistency(93, null), null);
  const m = buildConsistency(48, 25);
  assert.equal(m.match, false);
  assert.equal(m.diff, 23);
  assert.ok(m.text.includes("未自动改 status"));
  assert.equal(buildConsistency(53.4, 53).match, true);
});

test("24 status without valid percent -> statusPercent=null, consistency=null, warning kept", () => {
  const v = buildExecutionView({ schemaVersion: 1, items: [phase("phase-1", { status: "done", children: [task("a", 100)] }), phase("phase-2"), phase("phase-3")] }, { title: "x", stage: "s" });
  assert.equal(v.kind, "plan");
  assert.equal(v.statusPercent, null);
  assert.equal(v.consistency, null);
  assert.equal(v.planPercent, 33);
  assert.ok(hasWarn(v, "status.percent 缺失或无效"));
});

test("25 clean fixtures produce zero warnings and degraded=false (BOM/CRLF temp-dir read-only roundtrip)", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "prw-display-compat-"));
  try {
    const status = { title: "干净夹具", stage: "build", percent: 33, updated: "2026-12-29T21:00:00+08:00", blocks: [] };
    const plan = {
      schemaVersion: 1, updated: "2026-12-29T21:00:00+08:00",
      items: [
        phase("phase-1", { status: "done", percent: 100, children: [task("r1", 100)] }),
        phase("phase-2", { status: "pending", percent: 0, placeholder: true }),
        phase("phase-3", { status: "pending", percent: 0, placeholder: true }),
      ],
    };
    const statusFile = path.join(tmp, "status.json");
    const planFile = path.join(tmp, "execution-plan.json");
    fs.writeFileSync(statusFile, Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from(JSON.stringify(status, null, 2).replace(/\n/g, "\r\n") + "\r\n", "utf8")]));
    fs.writeFileSync(planFile, Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from(JSON.stringify(plan, null, 2).replace(/\n/g, "\r\n") + "\r\n", "utf8")]));
    const before = {
      files: fs.readdirSync(tmp).sort(),
      status: { sha: sha(fs.readFileSync(statusFile)), mtime: fs.statSync(statusFile).mtimeMs },
      plan: { sha: sha(fs.readFileSync(planFile)), mtime: fs.statSync(planFile).mtimeMs },
    };
    const sp = parseJsonText(fs.readFileSync(statusFile));
    const pp = parseJsonText(fs.readFileSync(planFile));
    assert.equal(sp.ok, true);
    assert.equal(pp.ok, true);
    const v = buildExecutionView(pp.value, sp.value, { id: "clean-fixture" });
    assert.equal(v.kind, "plan");
    assert.equal(v.planPercent, 33);
    assert.equal(v.statusPercent, 33);
    assert.equal(v.consistency.match, true);
    assert.deepEqual(v.warnings, []);
    assert.equal(v.degraded, false);
    const after = {
      files: fs.readdirSync(tmp).sort(),
      status: { sha: sha(fs.readFileSync(statusFile)), mtime: fs.statSync(statusFile).mtimeMs },
      plan: { sha: sha(fs.readFileSync(planFile)), mtime: fs.statSync(planFile).mtimeMs },
    };
    assert.deepEqual(after, before, "view building must not modify or add any file");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("26 read-only source scan: module has no fs import and no file-write calls", () => {
  const src = fs.readFileSync(LIB_FILE, "utf8");
  assert.equal(/^\s*import\s/m.test(src), false, "lib/prw-display-compat.mjs must stay dependency-free");
  assert.equal(/from\s+["'](?:node:)?fs["']|require\(\s*["']fs["']\s*\)/.test(src), false);
  assert.equal(/\b(writeFileSync|writeFile|appendFileSync|appendFile|createWriteStream|mkdirSync|mkdir|renameSync|rename|unlinkSync|unlink|rmSync|copyFileSync|copyFile)\b/.test(src), false);
  assert.ok(src.includes("export function buildExecutionView"));
  assert.ok(src.includes("export function parseJsonText"));
});

test("27 warning cap: excessive diagnostics are truncated with an omission marker", () => {
  const items = Array.from({ length: 100 }, () => "not-an-object");
  const r = normalizeExecutionNodes(items);
  assert.equal(r.items.length, 0);
  assert.equal(r.warnings.length, 61);
  assert.ok(r.warnings[60].includes("其余已省略"));
  const capped = capWarnings(Array.from({ length: 120 }, (_, i) => `w${i}`), 10);
  assert.equal(capped.length, 11);
  assert.ok(capped[10].includes("其余已省略"));
});

test("28 status.blocks optional: absent blocks + valid plan -> plan view; status.blocks non-array ignored with warning", () => {
  const plan = { schemaVersion: 1, items: [phase("phase-1", { status: "done", percent: 100, children: [task("a", 100)] }), phase("phase-2"), phase("phase-3")] };
  const v = buildExecutionView(plan, { title: "无 blocks 字段", stage: "build", percent: 33 });
  assert.equal(v.kind, "plan");
  assert.equal(v.planPercent, 33);
  assert.deepEqual(v.blocks, []);
  const v2 = buildExecutionView(null, { title: "blocks 坏类型", stage: "build", percent: 20, blocks: "oops" });
  assert.equal(v2.kind, "none");
  assert.ok(hasWarn(v2, "status.blocks 不是数组"));
});
