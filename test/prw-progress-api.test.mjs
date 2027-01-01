import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { listTaskProjects, readTaskProject, appendTaskLog, safeTaskId, setFreePrw, writeReviewRules } from "../lib/prw-progress-api.mjs";

function setup() {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "prw-api-"));
  const d = path.join(ws, ".dsh", "tasks", "demo-1");
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, "status.json"), JSON.stringify({
    title: "Demo", stage: "prw", percent: 30, updated: "2026-12-26T20:00:00+08:00",
    blocks: [{ id: "A", state: "running", percent: 30 }], next: "next step", blockers: [],
  }), "utf8");
  return ws;
}

test("listTaskProjects scans .dsh/tasks status.json and sorts", () => {
  const ws = setup();
  const list = listTaskProjects(ws);
  assert.equal(list.length, 1);
  assert.equal(list[0].id, "demo-1");
  assert.equal(list[0].title, "Demo");
  assert.equal(list[0].percent, 30);
});

test("readTaskProject returns status and log; appendTaskLog appends redacted", () => {
  const ws = setup();
  const entry = appendTaskLog(ws, "demo-1", { actor: "Lead", type: "decision", message: "token: secret123", evidence: "RESULT.md" });
  assert.match(entry.ts, /\+08:00$/);
  assert.equal(entry.message, "token: [REDACTED]");
  const p = readTaskProject(ws, "demo-1");
  assert.equal(p.status.stage, "prw");
  assert.equal(p.log.length, 1);
  assert.equal(p.log[0].evidence, "RESULT.md");
});

test("unsafe task ids are rejected", () => {
  assert.equal(safeTaskId("demo-1"), true);
  assert.equal(safeTaskId("../secret"), false);
  assert.equal(safeTaskId("a/b"), false);
  assert.throws(() => readTaskProject(setup(), "../secret"), /invalid task id/);
});

test("freePrw switch persists boolean and updates timestamp", () => {
  const ws = setup();
  const off = setFreePrw(ws, "demo-1", false);
  assert.equal(off.freePrw, false);
  assert.match(off.updated, /\+08:00$/);
  assert.equal(readTaskProject(ws, "demo-1").status.freePrw, false);
  const on = setFreePrw(ws, "demo-1", true);
  assert.equal(on.freePrw, true);
  assert.throws(() => setFreePrw(ws, "demo-1", "true"), /enabled must be boolean/);
});

test("API views attach non-destructive stageLabel (bilingual stage) and keep the original stage", () => {
  const ws = setup();
  const p = readTaskProject(ws, "demo-1");
  assert.equal(p.status.stage, "prw", "legacy/unknown stage stays as written");
  assert.deepEqual(p.status.stageLabel, { zh: "prw", en: "prw" });
  const list = listTaskProjects(ws);
  assert.equal(list[0].stage, "prw");
  assert.deepEqual(list[0].stageLabel, { zh: "prw", en: "prw" });
  // a Chinese stage keeps its original wording in zh; English/slug maps to the table zh
  const dir = path.join(ws, ".dsh", "tasks", "cn-1");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "status.json"), JSON.stringify({ title: "中文阶段", stage: "方案评审中", percent: 10 }), "utf8");
  const cn = readTaskProject(ws, "cn-1");
  assert.equal(cn.status.stage, "方案评审中");
  assert.deepEqual(cn.status.stageLabel, { zh: "方案评审中", en: "Plan review" });
  const dir2 = path.join(ws, ".dsh", "tasks", "slug-1");
  fs.mkdirSync(dir2, { recursive: true });
  fs.writeFileSync(path.join(dir2, "status.json"), JSON.stringify({ title: "slug", stage: "lead_acceptance", percent: 20 }), "utf8");
  assert.deepEqual(readTaskProject(ws, "slug-1").status.stageLabel, { zh: "等待 Lead 验收", en: "Lead acceptance" });
});

test("custom review rules persist in REVIEW-RULES.md and are returned with project", () => {
  const ws = setup();
  assert.equal(readTaskProject(ws, "demo-1").reviewRules, "");
  writeReviewRules(ws, "demo-1", "- 必须检查输出编码\n- 禁止跳过安全用例\n");
  const p = readTaskProject(ws, "demo-1");
  assert.match(p.reviewRules, /必须检查输出编码/);
  assert.throws(() => writeReviewRules(ws, "demo-1", "x".repeat(20001)), /too long/);
});
