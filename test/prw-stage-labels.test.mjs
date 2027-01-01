// PRW bilingual stage-label table tests (PLAN-FROZEN §1.1 / acceptance §3.2).
// Pure module tests: 12 frozen entries, normalization/aliases, Chinese kept as written, unknown raw,
// non-string tolerance; plus Host API view assertions for the non-destructive stageLabel field.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { STAGE_LABELS, normStage, lookupStageLabel, resolveStageLabel, formatStageLabel, stageLabelOf } from "../lib/prw-stage-labels.mjs";
import { readTaskProject, listTaskProjects } from "../lib/prw-progress-api.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SOURCE = fs.readFileSync(path.join(HERE, "..", "client.js"), "utf8");

const EXPECTED = [
  ["roundtable", "圆桌规划中", "Roundtable planning"],
  ["plan-review", "方案门审查", "Plan review"],
  ["implementation", "实施中", "Implementation"],
  ["self-test", "自测中", "Self-test"],
  ["artifact-review", "产物门审查", "Artifact review"],
  ["wh-verify", "WH 独立验证", "WH verification"],
  ["lead-acceptance", "等待 Lead 验收", "Lead acceptance"],
  ["done", "已完成", "Completed"],
  ["paused", "已暂停", "Paused"],
  ["blocked", "阻塞", "Blocked"],
  ["failed", "失败", "Failed"],
  ["unknown", "未知", "Unknown"],
];

test("STAGE_LABELS: 12 frozen entries with key/zh/en/aliases in the agreed order", () => {
  assert.equal(STAGE_LABELS.length, 12);
  assert.deepEqual(STAGE_LABELS.map(e => [e.key, e.zh, e.en]), EXPECTED);
  for (const e of STAGE_LABELS) {
    assert.ok(Array.isArray(e.aliases) && e.aliases.length > 0, `aliases for ${e.key}`);
    for (const a of e.aliases) assert.equal(typeof a, "string");
  }
  // frozen: cannot be mutated by callers (single source protection)
  assert.throws(() => { "use strict"; STAGE_LABELS.push({}); });
  assert.throws(() => { "use strict"; STAGE_LABELS[0].zh = "x"; });
  assert.throws(() => { "use strict"; STAGE_LABELS[0].aliases.push("x"); });
  const keys = STAGE_LABELS.map(e => e.key);
  assert.equal(new Set(keys).size, 12);
});

test("lookup: key, zh, en and all aliases (case/space/underscore/hyphen/trim insensitive)", () => {
  for (const e of STAGE_LABELS) {
    for (const token of [e.key, e.zh, e.en, ...e.aliases]) assert.equal(lookupStageLabel(token)?.key, e.key, `${token} -> ${e.key}`);
    // uppercase + surrounding whitespace + underscore variants normalize to the same entry
    assert.equal(lookupStageLabel("  " + e.key.toUpperCase() + "  ")?.key, e.key);
    assert.equal(lookupStageLabel(e.key.replace(/-/g, "_"))?.key, e.key);
  }
  // explicit demo aliases called out in PLAN-FROZEN §1.1
  for (const [alias, key] of [
    ["plan_review", "plan-review"], ["plan review", "plan-review"], ["planning", "roundtable"],
    ["roundtable_planning", "roundtable"], ["implementing", "implementation"], ["in_progress", "implementation"],
    ["executing", "implementation"], ["self_test", "self-test"], ["testing", "self-test"],
    ["review", "artifact-review"], ["code-review", "artifact-review"], ["artifact_review", "artifact-review"],
    ["wh-verify", "wh-verify"], ["verification", "wh-verify"], ["verify", "wh-verify"],
    ["lead_acceptance", "lead-acceptance"], ["acceptance", "lead-acceptance"],
    ["done", "done"], ["completed", "done"], ["paused", "paused"], ["blocked", "blocked"],
    ["failed", "failed"], ["error", "failed"], ["unknown", "unknown"], ["n/a", "unknown"],
  ]) assert.equal(lookupStageLabel(alias)?.key, key, `${alias} -> ${key}`);
  // normalized token: whitespace/underscore runs become one hyphen (full-width space is whitespace too)
  assert.equal(normStage("  Roundtable  Planning "), "roundtable-planning");
  assert.equal(normStage("roundtable\u3000planning"), "roundtable-planning");
  assert.equal(normStage("plan__review"), "plan-review");
  assert.equal(normStage("  方案评审中 "), "方案评审中");
  assert.equal(normStage(null), "");
  assert.equal(lookupStageLabel("   "), null);
});

test("resolve: Chinese input keeps its original Chinese wording in zh while en uses the table label", () => {
  const r = resolveStageLabel("方案评审中");
  assert.equal(r.key, "plan-review");
  assert.equal(r.zh, "方案评审中");
  assert.equal(r.en, "Plan review");
  assert.equal(r.raw, "方案评审中");
  // already-canonical Chinese stays as written too
  assert.deepEqual(resolveStageLabel(" 等待 Lead 验收 "), { key: "lead-acceptance", zh: "等待 Lead 验收", en: "Lead acceptance", raw: "等待 Lead 验收", hasCjk: true });
  // English / legacy slug: zh UI normalizes to the table zh; en UI uses table en
  for (const [input, key, zh, en] of [
    ["plan_review", "plan-review", "方案门审查", "Plan review"],
    ["WH-VERIFY", "wh-verify", "WH 独立验证", "WH verification"],
    ["implementing", "implementation", "实施中", "Implementation"],
    ["error", "failed", "失败", "Failed"],
    ["Roundtable   Planning", "roundtable", "圆桌规划中", "Roundtable planning"],
  ]) {
    const x = resolveStageLabel(input);
    assert.equal(x.key, key, input);
    assert.equal(x.zh, zh, `${input} zh`);
    assert.equal(x.en, en, `${input} en`);
    assert.equal(x.hasCjk, false);
  }
});

test("formatStageLabel: per-language display, unknown/empty/non-string tolerance, no translation of free text", () => {
  assert.equal(formatStageLabel("plan_review", "zh"), "方案门审查");
  assert.equal(formatStageLabel("plan_review", "en"), "Plan review");
  assert.equal(formatStageLabel("方案评审中", "zh"), "方案评审中");
  assert.equal(formatStageLabel("方案评审中", "en"), "Plan review");
  assert.equal(formatStageLabel("custom-stage", "zh"), "custom-stage");
  assert.equal(formatStageLabel("custom-stage", "en"), "custom-stage");
  assert.equal(formatStageLabel(" 自由文本阶段 ", "zh"), "自由文本阶段");
  assert.equal(formatStageLabel(" 自由文本阶段 ", "en"), "自由文本阶段");
  assert.equal(formatStageLabel("", "zh"), "—");
  assert.equal(formatStageLabel(null, "en"), "—");
  assert.equal(formatStageLabel(undefined, "zh"), "—");
  assert.deepEqual(stageLabelOf("方案评审中"), { zh: "方案评审中", en: "Plan review" });
  assert.deepEqual(stageLabelOf("done"), { zh: "已完成", en: "Completed" });
  assert.deepEqual(stageLabelOf("custom-stage"), { zh: "custom-stage", en: "custom-stage" });
  assert.deepEqual(stageLabelOf(""), { zh: "", en: "" });
  // weird inputs never throw
  for (const raw of [42, true, { a: 1 }, ["plan_review"]]) {
    assert.doesNotThrow(() => resolveStageLabel(raw));
    assert.doesNotThrow(() => formatStageLabel(raw, "en"));
  }
  assert.deepEqual(resolveStageLabel(42), { key: null, zh: "42", en: "42", raw: "42", hasCjk: false });
});

function wsWith(stage) {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "prw-stage-api-"));
  const d = path.join(ws, ".dsh", "tasks", "demo-stage");
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, "status.json"), JSON.stringify({ title: "阶段测试", stage, percent: 50, updated: "2026-12-31T22:00:00+08:00" }), "utf8");
  return { ws, file: path.join(d, "status.json") };
}

test("Host readTaskProject/listTaskProjects: non-destructive stageLabel{zh,en}; original stage unchanged; file untouched", () => {
  for (const [stage, zh, en] of [
    ["方案评审中", "方案评审中", "Plan review"],
    ["plan_review", "方案门审查", "Plan review"],
    ["wh-verify", "WH 独立验证", "WH verification"],
    ["done", "已完成", "Completed"],
    ["custom-stage", "custom-stage", "custom-stage"],
  ]) {
    const { ws, file } = wsWith(stage);
    const before = fs.readFileSync(file, "utf8");
    const p = readTaskProject(ws, "demo-stage");
    assert.equal(p.status.stage, stage, "original stage preserved");
    assert.deepEqual(p.status.stageLabel, { zh, en }, `stageLabel for ${stage}`);
    const list = listTaskProjects(ws);
    assert.equal(list.length, 1);
    assert.equal(list[0].stage, stage);
    assert.deepEqual(list[0].stageLabel, { zh, en });
    assert.equal(fs.readFileSync(file, "utf8"), before, "stageLabel never rewrites the task file");
  }
  // an odd on-disk stage is normalized by the reader (numeric 42 -> "unknown") and still yields a raw-safe label
  const { ws: ws2 } = wsWith(42);
  const p2 = readTaskProject(ws2, "demo-stage");
  assert.equal(p2.status.stage, "unknown");
  assert.deepEqual(p2.status.stageLabel, { zh: "未知", en: "Unknown" });
});

test("client.js consumes Host stageLabel and embeds no second mapping table (single source)", () => {
  assert.ok(SOURCE.includes("stageLabel"), "client reads Host stageLabel");
  // no second stage table: none of the frozen label strings are embedded as a table literal in client.js
  assert.ok(!/STAGE_LABELS\s*=\s*(Object\.freeze\()?\s*\[/.test(SOURCE), "no local STAGE_LABELS array in client.js");
  assert.ok(!SOURCE.includes("圆桌规划中") || !SOURCE.includes("'roundtable': '圆桌规划中'"), "no local key->label stage map");
  assert.ok(!/lead-acceptance['"]\s*:\s*['"]/.test(SOURCE), "no local stage-label map for lead-acceptance");
});
