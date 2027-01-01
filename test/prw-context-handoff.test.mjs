import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import {
  HANDOFF_MIN_TOKENS, HANDOFF_MAX_TOKENS, HANDOFF_DEFAULT_THRESHOLD_TOKENS, HANDOFF_DEFAULT_MAX_TITLE_BYTES,
  defaultHandoffConfig, normalizeHandoffConfig, readHandoffState, contextHandoffPath, setHandoffSettings,
  patchHandoffConfig, failureCooldownMs, evaluateHandoffGate, viewHandoffStatus, nextHandoffFailure,
  markHandoffSuccess, markHandoffFollowupDelivered, deriveMigratedTitle, normalizeTitleText, beijingYmd,
  scrubHandoffText, findUnsafeHandoffContent, assertHandoffOutputClean, listOfText,
  scanTaskFiles, loadTaskDocs, buildEvidencePool, classifyEvidenceFile, collectCredentialLocations,
  sanitizeCredentialLocations, buildHandoffDocument, generateHandoff, writeHandoffArtifacts,
  collectWorkspaceTitles, fallbackHandoffDirName, installContextHandoff, createHandoffHandlers,
} from "../lib/prw-context-handoff.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BIN = path.join(HERE, "..", "bin", "prw-context-handoff.mjs");
const NOW = Date.parse("2026-12-31T19:00:00+08:00"); // Beijing 2026-12-31 19:00
const ROUTE = { provider: "command-code", model: "deepseek/deepseek-v4.1-flash" };
const SENTINEL = "TOPSECRET_SENTINEL_7f3a9c";

function mkTmp(prefix = "prw-handoff-test-") { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)); }
function writeFile(root, rel, content) {
  const p = path.join(root, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content, "utf8");
  return p;
}
function readJson(p) { return JSON.parse(fs.readFileSync(p, "utf8").replace(/^\uFEFF/, "")); }
function linksIn(md) {
  const out = [];
  const re = /\[([^\]]+)\]\(<([^>]+)>\)/g;
  let m;
  while ((m = re.exec(md)) !== null) out.push({ label: m[1], target: m[2] });
  return out;
}

// ============================================================================
// 1. config / state / gate / naming
// ============================================================================

test("config: defaults, missing config does not write, valid settings persist atomically", () => {
  const prwHome = mkTmp();
  const def = defaultHandoffConfig();
  assert.equal(def.enabled, true);
  assert.equal(def.thresholdTokens, 1000000);
  assert.equal(def.minTokens, 64000);
  assert.equal(def.maxTokens, 2000000);
  const st = readHandoffState(prwHome);
  assert.equal(st.status, "missing");
  assert.deepEqual(st.config, def);
  assert.equal(fs.existsSync(contextHandoffPath(prwHome)), false, "reading must not create the file");
  const saved = setHandoffSettings(prwHome, { thresholdTokens: 64000 }, { rootId: "r1", now: 123 });
  assert.equal(saved.thresholdTokens, 64000);
  assert.equal(saved.enabled, true);
  assert.equal(saved.updatedAt, 123);
  assert.equal(fs.existsSync(contextHandoffPath(prwHome)), true);
  const st2 = readHandoffState(prwHome);
  assert.equal(st2.status, "ok");
  assert.equal(st2.config.thresholdTokens, 64000);
  assert.equal(st2.config.enabled, true);
  setHandoffSettings(prwHome, { enabled: false }, { now: 456 });
  assert.equal(readHandoffState(prwHome).config.enabled, false);
  setHandoffSettings(prwHome, { thresholdTokens: 2000000 }, { now: 789 });
  assert.equal(readHandoffState(prwHome).config.thresholdTokens, 2000000);
  // persisted JSON only contains known config keys (no secrets)
  const raw = fs.readFileSync(contextHandoffPath(prwHome), "utf8");
  assert.equal(raw.includes("TOPSECRET"), false);
});

test("config: invalid settings rejected with codes; corrupt/BOM tolerance; corrupt never overwritten", () => {
  const prwHome = mkTmp();
  for (const bad of [63999, 2000001, 1.5, "64000", NaN, null, 0]) {
    assert.throws(() => setHandoffSettings(prwHome, { thresholdTokens: bad }), (e) => e.code === "context_handoff_threshold_invalid" && e.statusCode === 400, `threshold ${bad}`);
  }
  assert.throws(() => setHandoffSettings(prwHome, { enabled: "yes" }), (e) => e.code === "context_handoff_enabled_invalid");
  assert.throws(() => setHandoffSettings(prwHome, {}), (e) => e.code === "context_handoff_settings_empty");
  assert.equal(fs.existsSync(contextHandoffPath(prwHome)), false, "rejected settings must not create a file");
  // 64K / 2M boundaries accepted
  assert.equal(setHandoffSettings(prwHome, { thresholdTokens: 64000 }).thresholdTokens, 64000);
  assert.equal(setHandoffSettings(prwHome, { thresholdTokens: 2000000 }).thresholdTokens, 2000000);
  // BOM tolerated
  fs.writeFileSync(contextHandoffPath(prwHome), "\uFEFF" + JSON.stringify({ enabled: false, thresholdTokens: 70000 }), "utf8");
  const bom = readHandoffState(prwHome);
  assert.equal(bom.status, "ok");
  assert.equal(bom.config.enabled, false);
  assert.equal(bom.config.thresholdTokens, 70000);
  // corrupt JSON: fallback defaults, refuses write, bytes unchanged
  const corruptText = "{ this is not json";
  fs.writeFileSync(contextHandoffPath(prwHome), corruptText, "utf8");
  const corrupt = readHandoffState(prwHome);
  assert.equal(corrupt.status, "corrupt");
  assert.deepEqual(corrupt.config, defaultHandoffConfig());
  assert.throws(() => setHandoffSettings(prwHome, { thresholdTokens: 80000 }), (e) => e.code === "context_handoff_corrupt" && e.statusCode === 409);
  assert.equal(fs.readFileSync(contextHandoffPath(prwHome), "utf8"), corruptText, "corrupt file must stay byte-identical");
  // out-of-range threshold in file also counts as corrupt
  fs.writeFileSync(contextHandoffPath(prwHome), JSON.stringify({ thresholdTokens: 1000 }), "utf8");
  assert.equal(readHandoffState(prwHome).status, "corrupt");
  assert.equal(readHandoffState(prwHome).config.thresholdTokens, HANDOFF_DEFAULT_THRESHOLD_TOKENS);
});

test("config M3: malformed migratedRoots / failures / lastHandoff entries are corrupt (never silently dropped)", () => {
  const prwHome = mkTmp();
  const goodMigrated = { newSessionId: "session-new-1", title: "标题-20261231", oldTitle: "标题", at: "2026-12-31T11:00:00.000Z", followupDelivered: true };
  const goodLast = { rootId: "r1", newSessionId: "session-new-1", newTitle: "标题-20261231", oldTitle: "标题", at: "2026-12-31T11:00:00.000Z", handoffFile: "/a/HANDOFF.md", handoffJson: "/a/HANDOFF.json", taskDir: "/a" };
  const goodFail = { at: NOW, code: "handoff_failed", message: "x", count: 1, halted: false };
  const base = { schemaVersion: 1, enabled: true, thresholdTokens: 1000000, migratedRoots: { r1: goodMigrated }, failures: {}, lastHandoff: goodLast };
  fs.writeFileSync(contextHandoffPath(prwHome), JSON.stringify(base), "utf8");
  assert.equal(readHandoffState(prwHome).status, "ok", "valid advanced config must normalize");

  const protoCase = JSON.parse('{"schemaVersion":1,"enabled":true,"thresholdTokens":1000000,"migratedRoots":{"__proto__":' + JSON.stringify(goodMigrated) + '},"failures":{},"lastHandoff":null}');
  const cases = [
    ["migrated true", { ...base, migratedRoots: { r1: true } }],
    ["migrated missing newSessionId", { ...base, migratedRoots: { r1: { title: "x", at: "t" } } }],
    ["migrated missing title", { ...base, migratedRoots: { r1: { newSessionId: "s", at: "t" } } }],
    ["migrated non-object", { ...base, migratedRoots: { r1: "yes" } }],
    ["migrated not object", { ...base, migratedRoots: [] }],
    ["migrated reserved key", protoCase],
    ["failures missing code", { ...base, failures: { r1: { at: NOW, count: 1 } } }],
    ["failures bad count", { ...base, failures: { r1: { at: NOW, count: 0, code: "x" } } }],
    ["failures non-object", { ...base, failures: { r1: 5 } }],
    ["lastHandoff missing handoffFile", { ...base, lastHandoff: { ...goodLast, handoffFile: undefined } }],
    ["lastHandoff non-object", { ...base, lastHandoff: "oops" }],
    ["threshold invalid", { ...base, thresholdTokens: 999 }],
    ["enabled invalid", { ...base, enabled: "true" }],
    ["updatedAt invalid", { ...base, updatedAt: "not-a-number" }],
  ];
  for (const [name, obj] of cases) {
    fs.writeFileSync(contextHandoffPath(prwHome), JSON.stringify(obj), "utf8");
    const st = readHandoffState(prwHome);
    assert.equal(st.status, "corrupt", `${name} must be corrupt`);
    assert.deepEqual(st.config.migratedRoots, {}, `${name}: fallback defaults must not carry migrated markers`);
    assert.throws(() => patchHandoffConfig(prwHome, (c) => c), (e) => e.code === "context_handoff_corrupt");
  }
  // valid failures entry accepted
  fs.writeFileSync(contextHandoffPath(prwHome), JSON.stringify({ ...base, failures: { r1: goodFail } }), "utf8");
  const ok = readHandoffState(prwHome);
  assert.equal(ok.status, "ok");
  assert.equal(ok.config.failures.r1.count, 1);
});

test("gate: >= threshold semantics, contextWindow clamping, missing pressure, disabled/migrated/failure reasons", () => {
  const cfg = defaultHandoffConfig();
  let g = evaluateHandoffGate({ config: cfg, pressureTokens: 999999, contextWindow: 2000000, rootId: "r1", now: NOW });
  assert.equal(g.eligible, false); assert.equal(g.reason, "below_threshold"); assert.equal(g.thresholdReached, false); assert.equal(g.effectiveThreshold, 1000000);
  g = evaluateHandoffGate({ config: cfg, pressureTokens: 1000000, contextWindow: 2000000, rootId: "r1", now: NOW });
  assert.equal(g.eligible, true); assert.equal(g.reason, "eligible"); assert.equal(g.thresholdReached, true);
  // model window smaller than configured threshold: effective = min(threshold, contextWindow)
  g = evaluateHandoffGate({ config: cfg, pressureTokens: 128000, contextWindow: 128000, rootId: "r1", now: NOW });
  assert.equal(g.eligible, true); assert.equal(g.effectiveThreshold, 128000);
  g = evaluateHandoffGate({ config: cfg, pressureTokens: 127999, contextWindow: 128000, rootId: "r1", now: NOW });
  assert.equal(g.eligible, false); assert.equal(g.reason, "below_threshold");
  // contextWindow larger than threshold does not raise the threshold
  g = evaluateHandoffGate({ config: cfg, pressureTokens: 1000000, contextWindow: 2000000 });
  assert.equal(g.eligible, true); assert.equal(g.effectiveThreshold, 1000000);
  // missing pressure / context window
  assert.equal(evaluateHandoffGate({ config: cfg, pressureTokens: null, contextWindow: 2000000 }).reason, "no_pressure_data");
  assert.equal(evaluateHandoffGate({ config: cfg, pressureTokens: 1000000, contextWindow: null }).eligible, true);
  // disabled: thresholdReached still true for status, not eligible
  const disabled = { ...cfg, enabled: false };
  g = evaluateHandoffGate({ config: disabled, pressureTokens: 1000000 });
  assert.equal(g.eligible, false); assert.equal(g.reason, "disabled"); assert.equal(g.thresholdReached, true);
  // migrated
  const migrated = { ...cfg, migratedRoots: { r1: { newSessionId: "s", title: "t", at: "a" } } };
  g = evaluateHandoffGate({ config: migrated, pressureTokens: 5000000, rootId: "r1" });
  assert.equal(g.reason, "already_migrated"); assert.equal(g.eligible, false);
  // failure cooldown / halted
  const f1 = nextHandoffFailure(null, { code: "x", message: "m", now: NOW });
  assert.deepEqual({ count: f1.count, halted: f1.halted }, { count: 1, halted: false });
  assert.equal(failureCooldownMs(1), 5 * 60 * 1000);
  assert.equal(failureCooldownMs(2), 10 * 60 * 1000);
  assert.equal(failureCooldownMs(3), 20 * 60 * 1000);
  assert.equal(failureCooldownMs(20), 6 * 60 * 60 * 1000);
  g = evaluateHandoffGate({ config: cfg, pressureTokens: 1000000, rootId: "r1", now: NOW + 5 * 60 * 1000 - 1, failure: f1 });
  assert.equal(g.reason, "failure_cooldown"); assert.equal(g.eligible, false);
  g = evaluateHandoffGate({ config: cfg, pressureTokens: 1000000, rootId: "r1", now: NOW + 5 * 60 * 1000, failure: f1 });
  assert.equal(g.reason, "eligible");
  const f3 = nextHandoffFailure({ ...f1, count: 2 }, { code: "x", now: NOW });
  assert.equal(f3.count, 3); assert.equal(f3.halted, true);
  g = evaluateHandoffGate({ config: cfg, pressureTokens: 1000000, rootId: "r1", now: NOW + 10 * 24 * 3600 * 1000, failure: f3 });
  assert.equal(g.reason, "failure_halted"); assert.equal(g.eligible, false);
  // view status uses lastHandoff/latestHandoff mapping
  const prwHome = mkTmp();
  markHandoffSuccess(prwHome, { rootId: "r1", newSessionId: "session-new-1", newTitle: "标题-20261231", oldTitle: "标题", at: "2026-12-31T11:00:00.000Z", handoffFile: "/a/HANDOFF.md", handoffJson: "/a/HANDOFF.json", taskDir: "/a", workspace: "/ws" }, { now: NOW });
  const v = viewHandoffStatus({ prwHome, rootId: "r1", pressure: { pressureTokens: 1500000, contextWindow: 2000000 }, now: NOW });
  assert.equal(v.latestHandoff.oldSessionId, "r1"); assert.equal(v.latestHandoff.newSessionId, "session-new-1"); assert.equal(v.latestHandoff.title, "标题-20261231");
  assert.equal(v.migrated.newSessionId, "session-new-1"); assert.equal(v.migrated.followupDelivered, false);
  assert.equal(v.thresholdReached, true); assert.equal(v.reason, "already_migrated");
  markHandoffFollowupDelivered(prwHome, "r1", { now: NOW + 1 });
  assert.equal(readHandoffState(prwHome).config.migratedRoots.r1.followupDelivered, true);
  const missingView = viewHandoffStatus({ prwHome: mkTmp(), rootId: "r1", pressure: { pressureTokens: 1000000, contextWindow: 2000000 }, now: NOW });
  assert.equal(missingView.configStatus, "missing"); assert.equal(missingView.migrated, null); assert.equal(missingView.reason, "eligible");
});

test("naming: date replacement, append, empty fallback, Beijing timezone, whitespace/control normalization", () => {
  const d = "2026-12-31";
  assert.equal(deriveMigratedTitle("！多智能体协同方案规划20261223", d, []).title, "！多智能体协同方案规划20261231");
  assert.equal(deriveMigratedTitle("foo-2026-12-23", d, []).title, "foo-20261231");
  assert.equal(deriveMigratedTitle("foo 20261223", d, []).title, "foo 20261231");
  assert.equal(deriveMigratedTitle("foo-20261223", d, []).title, "foo-20261231");
  assert.equal(deriveMigratedTitle("20261223", d, []).title, "20261231");
  assert.equal(deriveMigratedTitle("foo", d, []).title, "foo-20261231");
  assert.equal(deriveMigratedTitle("foo", d, []).mode, "appended_date");
  assert.equal(deriveMigratedTitle("foo20261223", d, []).mode, "replaced_date");
  for (const empty of ["", "   ", "\u0000\t\n", "\u200b\uFEFF"]) {
    const r = deriveMigratedTitle(empty, d, []);
    assert.equal(r.ok, true, JSON.stringify(empty));
    assert.equal(r.title, "PRW-20261231", JSON.stringify(empty));
    assert.equal(r.mode, "fallback_empty");
  }
  assert.equal(deriveMigratedTitle("  foo\t bar  ", d, []).title, "foo bar-20261231");
  assert.equal(deriveMigratedTitle("foo\u200b-20261223", d, []).title, "foo-20261231");
  assert.equal(deriveMigratedTitle("foo-\u001b[31m20261223", d, []).title, "foo-20261231");
  // 2026-12-31T15:59:59Z = Beijing 23:59:59 same day; 16:30Z = Beijing next day 00:30
  assert.equal(deriveMigratedTitle("foo", new Date("2026-12-31T15:59:59Z"), []).title, "foo-20261231");
  assert.equal(deriveMigratedTitle("foo", new Date("2026-12-31T16:30:00Z"), []).title, "foo-20270101");
  assert.equal(deriveMigratedTitle("foo", Date.parse("2026-12-31T16:00:00Z"), []).title, "foo-20270101");
  assert.equal(beijingYmd(new Date("2026-12-31T16:30:00Z")), "20270101");
  assert.equal(deriveMigratedTitle("foo", "20261231", []).title, "foo-20261231");
  assert.equal(deriveMigratedTitle("foo", "2026-12-31", []).title, "foo-20261231");
  assert.equal(deriveMigratedTitle("foo", "not-a-date", []).code, "handoff_today_invalid");
  assert.equal(deriveMigratedTitle("foo", null, []).code, "handoff_today_invalid");
  assert.equal(deriveMigratedTitle("foo", "20261340", []).code, "handoff_today_invalid");
  // date-like but invalid calendar date is treated as a normal title suffix
  assert.equal(deriveMigratedTitle("foo20261340", d, []).title, "foo20261340-20261231");
});

test("naming: conflicts a..z in order, case-insensitive, exhausted after z, no unbounded suffixing", () => {
  const d = "2026-12-31";
  const base = "foo-20261231";
  let r = deriveMigratedTitle("foo", d, [base]);
  assert.equal(r.ok, true); assert.equal(r.title, base + "a"); assert.equal(r.suffix, "a");
  r = deriveMigratedTitle("foo", d, [base, base + "a", base + "b"]);
  assert.equal(r.title, base + "c");
  const throughY = [base, ..."abcdefghijklmnopqrstuvwxy".split("").map((c) => base + c)];
  r = deriveMigratedTitle("foo", d, throughY);
  assert.equal(r.ok, true); assert.equal(r.title, base + "z");
  // case-insensitive conflict detection
  r = deriveMigratedTitle("foo", d, ["FOO-20261231", "FOO-20261231A"]);
  assert.equal(r.title, "foo-20261231b");
  // base present but a is free -> a
  r = deriveMigratedTitle("foo", d, [base, base + "b", base + "c"]);
  assert.equal(r.title, base + "a");
  // a..z all taken -> exhausted failure
  const all = [base, ..."abcdefghijklmnopqrstuvwxyz".split("").map((c) => base + c)];
  r = deriveMigratedTitle("foo", d, all);
  assert.equal(r.ok, false); assert.equal(r.code, "handoff_title_exhausted"); assert.equal(r.error, "handoff_title_exhausted");
  assert.equal("title" in r, false);
  // reservedTitles participate too
  r = deriveMigratedTitle("foo", d, [], { reservedTitles: [base] });
  assert.equal(r.title, base + "a");
  // non-array / garbage existing titles are tolerated
  r = deriveMigratedTitle("foo", d, "garbage");
  assert.equal(r.title, base);
  r = deriveMigratedTitle("foo", d, [null, 5, "", "  ", "foo-20261231"]);
  assert.equal(r.title, base + "a");
});

test("naming: UTF-8 byte budget (default 80) keeps date and suffix, truncates prefix only", () => {
  assert.equal(HANDOFF_DEFAULT_MAX_TITLE_BYTES, 80);
  const longCn = "很长的会话标题".repeat(10); // 210 bytes
  const d = "2026-12-31";
  let r = deriveMigratedTitle(longCn, d, []);
  assert.equal(r.ok, true);
  assert.ok(Buffer.byteLength(r.title, "utf8") <= 80, "result must fit 80 bytes");
  assert.ok(r.title.endsWith("-20261231"));
  assert.ok(!r.title.includes("\uFFFD"));
  assert.ok(Buffer.byteLength(r.title, "utf8") >= 75 && Buffer.byteLength(r.title, "utf8") <= 80);
  r = deriveMigratedTitle(longCn, d, [deriveMigratedTitle(longCn, d, []).title]);
  assert.equal(r.ok, true);
  assert.ok(Buffer.byteLength(r.title, "utf8") <= 80);
  assert.ok(r.title.endsWith("-20261231a"), r.title);
  const longDated = longCn + "-20261223";
  r = deriveMigratedTitle(longDated, d, []);
  assert.equal(r.ok, true);
  assert.ok(Buffer.byteLength(r.title, "utf8") <= 80);
  assert.ok(r.title.endsWith("20261231"));
  // custom budget; too small -> explicit failure
  assert.equal(deriveMigratedTitle(longCn, d, [], { maxTitleBytes: 20 }).title.length > 0, true);
  assert.ok(Buffer.byteLength(deriveMigratedTitle(longCn, d, [], { maxTitleBytes: 20 }).title, "utf8") <= 20);
  const tiny = deriveMigratedTitle("foo", d, [], { maxTitleBytes: 4 });
  assert.equal(tiny.ok, false); assert.equal(tiny.code, "handoff_title_budget_invalid");
  assert.equal(normalizeTitleText("  a\r\nb\t c  "), "a b c");
});

// ============================================================================
// 2. HANDOFF generation
// ============================================================================

function makeFullTask(ws, { rootId = "session-root-1", statusExtras = {}, decisionLog, resume, manifestItems, handoffExisting = true } = {}) {
  const taskDir = path.join(ws, ".dsh", "tasks", "demo-task");
  fs.mkdirSync(taskDir, { recursive: true });
  const status = {
    title: "演示任务", stage: "build", percent: 42, current: "实现中", next: "跑回归测试",
    blockers: ["等待评审"], needsDecision: ["是否扩展"], unverified: ["真实 DSH 端到端"], risks: ["原生压缩可能提前清空压力"],
    watchSessionId: rootId, updated: "2026-12-31T19:00:00+08:00", ...statusExtras,
  };
  writeFile(taskDir, "status.json", JSON.stringify(status, null, 2));
  writeFile(taskDir, "task.md", "# task\n任务书正文\n");
  writeFile(taskDir, "PLAN-FROZEN.md", "# frozen\n");
  writeFile(taskDir, "TASK-SPLIT.md", "# split\n");
  writeFile(taskDir, "decision-log.md", decisionLog ?? "# log\n## 2026-12-31 18:00 — 开工\n- 决定：先写测试\n## 2026-12-31 18:30 — 踩坑：试过无效的 X 路径\n- 踩坑：不要重复使用旧路径\n");
  writeFile(taskDir, "RESUME.md", resume ?? "# RESUME\n## 下一步\n- 运行定向测试\n## 已知坑\n- 禁走路径：直接改生产数据\n");
  writeFile(taskDir, "work/gates/PM-PLAN-demo.md", "# plan\n");
  writeFile(taskDir, "work/gates/REVIEW-PLAN-demo.md", "# review plan\n");
  writeFile(taskDir, "work/gates/REVIEW-ARTIFACT-demo.md", "# review artifact\n");
  writeFile(taskDir, "work/gates/WH-demo.md", "# wh\n");
  writeFile(taskDir, "work/evidence/test.log", "ok\n");
  writeFile(taskDir, "work/evidence/package-lock.json", JSON.stringify({ a: 1 }));
  writeFile(taskDir, "work/evidence/report.md", "# evidence report\n");
  // realistic artifact names (hyphen + uppercase + digits) must never trip the secret guard
  writeFile(taskDir, "work/gates/REVIEW-PLAN-context-handoff-r2.md", "# review plan r2\n");
  writeFile(taskDir, "work/evidence/PM-npm-test-1.log", "tests 504 pass 503\n");
  writeFile(taskDir, "work/evidence/HANDOFF-20261231-190000.md", "# archived handoff sample\n");
  writeFile(taskDir, "evidence/finding.md", "# finding\n证据正文\n");
  writeFile(taskDir, "evidence/other.txt", "other evidence\n");
  writeFile(taskDir, "evidence/extra-note.md", "# extra note\n");
  const manifest = {
    schemaVersion: 1,
    items: manifestItems ?? [
      { id: "ev-finding", kind: "file", path: "finding.md", title: "关键发现", summary: "证据池中的关键发现摘要" },
      { id: "ev-other", kind: "file", path: "other.txt", label: "其他证据" },
      { id: "ev-missing", kind: "file", path: "missing.md", title: "缺失证据" },
      { id: "ev-url", kind: "url", url: "https://example.com/report", title: "外部报告" },
    ],
  };
  writeFile(taskDir, "evidence/EVIDENCE-MANIFEST.json", JSON.stringify(manifest, null, 2));
  if (handoffExisting) {
    writeFile(taskDir, "HANDOFF.md", "# OLD HANDOFF\n旧内容\n");
    writeFile(taskDir, "HANDOFF.json", JSON.stringify({ old: true }) + "\n");
  }
  return { taskDir, status };
}

function genFull(opts = {}) {
  const root = mkTmp();
  const ws = path.join(root, "ws");
  const homeDir = path.join(root, "home");
  fs.mkdirSync(homeDir, { recursive: true });
  const { taskDir, status } = makeFullTask(ws, opts.taskOpts ?? {});
  const prwHome = path.join(root, "prw");
  const gen = generateHandoff({
    taskDir, workspaceDir: ws, rootId: "session-root-1", oldTitle: "旧会话", newTitle: "旧会话-20261231",
    now: new Date(opts.now ?? NOW), route: ROUTE, pressure: { pressureTokens: 1000000, contextWindow: 2000000 },
    prwHome, dshHome: root, homeDir, credentialHints: opts.credentialHints ?? [], boundTask: true, write: true,
  });
  return { root, ws, homeDir, taskDir, status, prwHome, gen };
}

test("HANDOFF full fixture: 9 sections, links exist, sha256/bytes/mtime, JSON manifest, evidence pool, backup", () => {
  const { taskDir, gen } = genFull();
  assert.equal(gen.ok, true);
  assert.equal(gen.handoffFile, path.join(taskDir, "HANDOFF.md"));
  assert.equal(gen.handoffJson, path.join(taskDir, "HANDOFF.json"));
  const md = fs.readFileSync(gen.handoffFile, "utf8");
  const manifest = readJson(gen.handoffJson);
  for (let n = 0; n <= 8; n++) assert.match(md, new RegExp("^## " + n + "\\. ", "m"), `section ${n} heading`);
  // every relative link target exists (including HANDOFF.json and evidence/ dir)
  const links = linksIn(md);
  assert.ok(links.length > 10, "expected multiple links");
  for (const l of links) {
    if (/^https?:\/\//i.test(l.target)) continue;
    const p = path.resolve(taskDir, l.target);
    assert.equal(fs.existsSync(p), true, `markdown link target must exist: ${l.target}`);
  }
  // no links to missing files
  assert.equal(links.some((l) => l.target.includes("missing.md")), false, "missing evidence must not be linked");
  assert.ok(md.includes("未找到"), "missing entries must be marked 未找到");
  assert.ok(md.includes("证据池中的关键发现摘要"));
  assert.ok(md.includes("证据目录"));
  // file bus: ordered, all entries have sha256 (64 hex) / bytes / mtime / purpose, hashes match real files
  assert.ok(manifest.files.length > 10);
  assert.ok(["task.md", "PLAN-FROZEN.md", "status.json", "decision-log.md"].includes(manifest.files[0].relPath), "priority order starts with core docs");
  for (const f of manifest.files) {
    assert.match(f.sha256, /^[0-9a-f]{64}$/, f.relPath);
    assert.equal(typeof f.bytes, "number");
    assert.ok(f.bytes > 0);
    assert.equal(typeof f.purpose, "string"); assert.ok(f.purpose.length > 0);
    assert.equal(Number.isNaN(Date.parse(f.mtime)), false);
    const real = fs.readFileSync(f.path);
    assert.equal(f.bytes, real.length);
    assert.equal(f.sha256, createHash("sha256").update(real).digest("hex"));
  }
  const rels = manifest.files.map((f) => f.relPath);
  assert.ok(rels.indexOf("work/gates/PM-PLAN-demo.md") < rels.indexOf("work/gates/REVIEW-PLAN-demo.md"));
  assert.ok(rels.indexOf("work/gates/REVIEW-PLAN-demo.md") < rels.indexOf("work/gates/REVIEW-ARTIFACT-demo.md"));
  assert.ok(rels.indexOf("work/gates/REVIEW-ARTIFACT-demo.md") < rels.indexOf("work/evidence/test.log"));
  assert.ok(rels.includes("evidence/EVIDENCE-MANIFEST.json"));
  assert.equal(rels.includes("HANDOFF.md") || rels.includes("HANDOFF.json"), false, "self artifacts are not in the file bus");
  // evidence pool
  const ev = manifest.evidence;
  const finding = ev.find((e) => e.id === "ev-finding");
  assert.ok(finding && finding.exists === true && finding.relPath === "evidence/finding.md" && /^[0-9a-f]{64}$/.test(finding.sha256));
  const missing = ev.find((e) => e.id === "ev-missing");
  assert.equal(missing.exists, false); assert.equal(missing.skipped, undefined);
  const url = ev.find((e) => e.id === "ev-url");
  assert.equal(url.external, true); assert.equal(url.url, "https://example.com/report");
  assert.ok(manifest.sections.evidencePool.extras.some((x) => x.relPath === "evidence/extra-note.md"), "unreferenced evidence listed as extras");
  assert.equal(links.some((l) => l.target === "evidence/extra-note.md"), true, "extra evidence file is linked");
  // top-level machine-readable fields
  for (const k of ["schemaVersion", "generatedAt", "rootId", "oldTitle", "newTitle", "taskDir", "sections", "files", "evidence", "nextAction", "credentialsLocations", "migratedFrom"]) assert.ok(k in manifest, `missing ${k}`);
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.rootId, "session-root-1");
  assert.equal(manifest.oldTitle, "旧会话");
  assert.equal(manifest.newTitle, "旧会话-20261231");
  assert.deepEqual(manifest.migratedFrom, { sessionId: "session-root-1", title: "旧会话" });
  assert.equal(manifest.nextAction, "跑回归测试");
  assert.equal(manifest.sections.progress.percent, 42);
  assert.equal(manifest.sections.progress.stage, "build");
  assert.deepEqual(manifest.sections.progress.blockers, ["等待评审"]);
  assert.deepEqual(manifest.sections.progress.needsDecision, ["是否扩展"]);
  assert.deepEqual(manifest.sections.risks.unverified, ["真实 DSH 端到端"]);
  assert.ok(manifest.sections.pitfalls.some((p) => p.includes("踩坑") || p.includes("禁走")));
  assert.ok(Array.isArray(manifest.credentialsLocations) && manifest.credentialsLocations.length >= 2);
  // existing HANDOFF.md + HANDOFF.json archived with original bytes
  assert.equal(gen.backups.length, 2);
  const mdBackup = gen.backups.find((b) => b.endsWith(".md"));
  const jsonBackup = gen.backups.find((b) => b.endsWith(".json"));
  assert.ok(mdBackup.startsWith(path.join(taskDir, "handoff-archive") + path.sep));
  assert.equal(fs.readFileSync(mdBackup, "utf8"), "# OLD HANDOFF\n旧内容\n");
  assert.equal(readJson(jsonBackup).old, true);
  assert.match(path.basename(mdBackup), /^HANDOFF-\d{8}-\d{6}\.md$/);
  assert.equal(md === "# OLD HANDOFF\n旧内容\n", false);
  // JSON pretty-printed & valid
  assert.equal(JSON.parse(fs.readFileSync(gen.handoffJson, "utf8")).kind, "prw-context-handoff");
});

test("HANDOFF missing files: no fabrication, no broken links, 未找到/未记录 shown", () => {
  const root = mkTmp(); const ws = path.join(root, "ws"); fs.mkdirSync(ws, { recursive: true });
  const taskDir = path.join(root, "empty-task"); fs.mkdirSync(taskDir, { recursive: true });
  const homeDir = path.join(root, "home"); fs.mkdirSync(homeDir, { recursive: true });
  const gen = generateHandoff({ taskDir, workspaceDir: ws, rootId: "r-empty", oldTitle: null, newTitle: "PRW-20261231", now: new Date(NOW), prwHome: path.join(root, "prw"), dshHome: root, homeDir, write: true });
  const md = fs.readFileSync(gen.handoffFile, "utf8");
  for (let n = 0; n <= 8; n++) assert.match(md, new RegExp("^## " + n + "\\. ", "m"));
  for (const l of linksIn(md)) {
    if (/^https?:\/\//i.test(l.target)) continue;
    assert.equal(fs.existsSync(path.resolve(taskDir, l.target)), true, `link must exist: ${l.target}`);
  }
  assert.ok(md.includes("未找到"));
  assert.ok(md.includes("未记录"));
  assert.equal(fs.existsSync(path.join(taskDir, "task.md")), false, "must not fabricate task.md");
  assert.equal(fs.existsSync(path.join(taskDir, "status.json")), false, "must not fabricate status.json");
  assert.equal(fs.existsSync(path.join(taskDir, "PLAN-FROZEN.md")), false);
  const manifest = readJson(gen.handoffJson);
  assert.deepEqual(manifest.files, []);
  assert.deepEqual(manifest.evidence, []);
  assert.equal(manifest.boundTask, false);
  assert.equal(manifest.nextAction, null);
  assert.ok(manifest.sections.missingTaskDocs.includes("task.md"));
  assert.equal(manifest.credentialsLocations.some((c) => c.name.includes("npm")), true);
});

test("HANDOFF bad manifest / unusual status types: tolerant, no [object Object], valid output", () => {
  const root = mkTmp(); const ws = path.join(root, "ws"); fs.mkdirSync(ws, { recursive: true });
  const taskDir = path.join(ws, ".dsh", "tasks", "weird");
  writeFile(taskDir, "status.json", "\uFEFF" + JSON.stringify({ title: "怪异", stage: "x", percent: 5, current: { nested: "现状" }, next: ["next-line"], blockers: [{ id: "b1", state: "wait" }, null], needsDecision: "line1\nline2", unverified: [1, true], risks: { a: 1 } }));
  writeFile(taskDir, "evidence/EVIDENCE-MANIFEST.json", "{ broken json");
  writeFile(taskDir, "evidence/raw.txt", "raw evidence\n");
  const homeDir = path.join(root, "home"); fs.mkdirSync(homeDir, { recursive: true });
  const gen = generateHandoff({ taskDir, workspaceDir: ws, rootId: "r-weird", oldTitle: "旧", newTitle: "新", now: new Date(NOW), prwHome: path.join(root, "prw"), dshHome: root, homeDir, write: true });
  const md = fs.readFileSync(gen.handoffFile, "utf8");
  const manifest = readJson(gen.handoffJson);
  assert.equal(md.includes("[object Object]"), false);
  assert.ok(md.includes("{\"nested\":\"现状\"}"));
  assert.ok(md.includes("解析失败"));
  assert.equal(manifest.sections.evidencePool.manifestStatus, "invalid");
  assert.ok(manifest.evidence.includes("raw evidence") === false && manifest.sections.evidencePool.extras.some((x) => x.relPath === "evidence/raw.txt"));
  assert.deepEqual(manifest.sections.progress.needsDecision, ["line1", "line2"]);
  assert.equal(manifest.sections.risks.risks[0], "{\"a\":1}");
  assert.deepEqual(manifest.sections.risks.unverified, ["1", "true"]);
  // scanTaskFiles skips secret-like names and records counts
  writeFile(taskDir, "credentials.json", "{\"x\":1}");
  writeFile(taskDir, ".env", "A=1");
  writeFile(taskDir, "work/keys.pem", "pem");
  const scan = scanTaskFiles(taskDir);
  assert.equal(scan.files.some((f) => /credential|\.env|keys\.pem/.test(f.relPath)), false);
  assert.ok(scan.skipped.sensitive >= 3);
  // classifyEvidenceFile rejects outside + symlink-free non-file
  assert.equal(classifyEvidenceFile(taskDir, path.join(root, "outside.txt")).reason, "outside");
  assert.equal(classifyEvidenceFile(taskDir, taskDir).reason, "not_file");
});

test("HANDOFF backup: existing files are never overwritten without backup; backup failure aborts", () => {
  const root = mkTmp(); const ws = path.join(root, "ws");
  const { taskDir } = makeFullTask(ws, { handoffExisting: true });
  const homeDir = path.join(root, "home"); fs.mkdirSync(homeDir, { recursive: true });
  // make the archive path unusable: a file named handoff-archive inside taskDir
  fs.rmSync(path.join(taskDir, "handoff-archive"), { recursive: true, force: true });
  fs.writeFileSync(path.join(taskDir, "handoff-archive"), "blocker", "utf8");
  const before = fs.readFileSync(path.join(taskDir, "HANDOFF.md"), "utf8");
  assert.throws(() => generateHandoff({ taskDir, workspaceDir: ws, rootId: "r1", oldTitle: "旧", newTitle: "新-20261231", now: new Date(NOW), prwHome: path.join(root, "prw"), dshHome: root, homeDir, write: true }),
    (e) => e.code === "handoff_backup_failed");
  assert.equal(fs.readFileSync(path.join(taskDir, "HANDOFF.md"), "utf8"), before, "old HANDOFF.md must remain untouched when backup fails");
  // two same-second writes produce distinct backup names
  fs.rmSync(path.join(taskDir, "handoff-archive"));
  const g1 = generateHandoff({ taskDir, workspaceDir: ws, rootId: "r1", oldTitle: "旧", newTitle: "新-20261231", now: new Date(NOW), prwHome: path.join(root, "prw"), dshHome: root, homeDir, write: true });
  const g2 = generateHandoff({ taskDir, workspaceDir: ws, rootId: "r1", oldTitle: "旧", newTitle: "新-20261231", now: new Date(NOW), prwHome: path.join(root, "prw"), dshHome: root, homeDir, write: true });
  assert.ok(g1.backups.length >= 2 && g2.backups.length >= 2);
  assert.equal(new Set([...g1.backups, ...g2.backups]).size, g1.backups.length + g2.backups.length, "backup names must not collide");
});

test("credentials M4: sentinel never leaks from hints, default locations, files, status, decision-log, RESUME or manifest", () => {
  const root = mkTmp(); const ws = path.join(root, "ws");
  const homeDir = path.join(root, "home"); fs.mkdirSync(path.join(homeDir, "Desktop", "token管理"), { recursive: true });
  fs.writeFileSync(path.join(homeDir, ".npmrc"), `//registry.npmjs.org/:_authToken=${SENTINEL}\n`, "utf8");
  fs.writeFileSync(path.join(homeDir, "Desktop", "token管理", "service.txt"), SENTINEL, "utf8");
  const statusExtras = {
    title: `演示 ${SENTINEL}`, current: `当前进度 ${SENTINEL}，已完成可读摘要`, next: `下一步 ${SENTINEL}`,
    blockers: [`阻塞 token=${SENTINEL}`, "正常阻塞"],
    needsDecision: `需要决定 ${SENTINEL}`,
    unverified: [`未验证 ${SENTINEL}`], risks: [`风险 ${SENTINEL}`], pitfalls: [`踩坑 ${SENTINEL}`],
  };
  const manifestItems = [
    { id: `ev-${SENTINEL}`, kind: "file", path: "finding.md", title: `关键发现 ${SENTINEL}`, label: `标签 ${SENTINEL}`, summary: `摘要 ${SENTINEL} 以及可读内容` },
    { id: "ev-env", kind: "file", path: ".env", title: `环境文件 ${SENTINEL}`, summary: `token=${SENTINEL}` },
    { id: "ev-secret", kind: "file", path: "credentials.json", title: "凭据文件" },
    { id: "ev-npmrc", kind: "file", path: "work/keys.pem", title: "密钥" },
  ];
  const decisionLog = `# log\n## 2026-12-31 — 踩坑 ${SENTINEL}\n- 决定：使用 token: ${SENTINEL} 的环境变量（仅引用名称）\n- 正常记录：保留可读摘要\n`;
  const resume = `# RESUME\n## 下一步\n- 运行测试并检查 ${SENTINEL}\n## 已踩坑\n- 禁走 ${SENTINEL}\n`;
  const { taskDir, status } = makeFullTask(ws, { statusExtras, decisionLog, resume, manifestItems, handoffExisting: false });
  // secret files and sentinel-named files inside the task dir
  writeFile(taskDir, "credentials.json", JSON.stringify({ password: SENTINEL }));
  writeFile(taskDir, ".env", `PASSWORD=${SENTINEL}\n`);
  writeFile(taskDir, "work/keys.pem", SENTINEL);
  writeFile(taskDir, `TOPSECRET_DATA_${SENTINEL}.txt`, SENTINEL);
  writeFile(taskDir, "evidence/.env", `SECRET=${SENTINEL}\n`);
  const hints = [{ name: "服务A", purpose: "登录", location: "桌面/token管理", exists: true, valid: "有效（测试）", twoFactor: "本人处理", value: SENTINEL, token: SENTINEL, password: SENTINEL, secret: SENTINEL, cookie: SENTINEL, apiKey: SENTINEL }];
  const gen = generateHandoff({
    taskDir, workspaceDir: ws, rootId: "session-root-1", oldTitle: "旧会话", newTitle: "新-20261231",
    now: new Date(NOW), route: ROUTE, pressure: { pressureTokens: 1000000, contextWindow: 2000000 },
    prwHome: path.join(root, "prw"), dshHome: root, homeDir, credentialHints: hints, boundTask: true, write: true,
  });
  const md = fs.readFileSync(gen.handoffFile, "utf8");
  const jsonText = fs.readFileSync(gen.handoffJson, "utf8");
  assert.equal(md.includes(SENTINEL), false, "HANDOFF.md must not contain the sentinel");
  assert.equal(jsonText.includes(SENTINEL), false, "HANDOFF.json must not contain the sentinel");
  assert.equal(JSON.stringify(gen).includes(SENTINEL), false, "generator result must not contain the sentinel");
  const manifest = JSON.parse(jsonText);
  // free text still readable and scrubbed with placeholders
  assert.ok(md.includes("当前进度"));
  assert.ok(md.includes("[REDACTED"));
  // sensitive files are absent from files / evidence links
  const rels = manifest.files.map((f) => f.relPath);
  for (const bad of ["credentials.json", ".env", "work/keys.pem"]) assert.equal(rels.some((r) => r.includes(bad)), false, `${bad} must be skipped`);
  assert.equal(rels.some((r) => r.includes("TOPSECRET")), false);
  const envItem = manifest.evidence.find((e) => e.id === "ev-env");
  assert.equal(envItem.skipped, true); assert.equal(envItem.skipReason, "sensitive");
  assert.equal("path" in envItem || "relPath" in envItem, false, "sensitive evidence entry must not expose paths");
  const secItem = manifest.evidence.find((e) => e.id === "ev-secret");
  assert.equal(secItem.skipped, true); assert.equal(secItem.skipReason, "sensitive");
  assert.equal(JSON.stringify(manifest.evidence).includes("credentials.json"), false);
  assert.equal(JSON.stringify(manifest.evidence).includes("keys.pem"), false);
  // positive control: manifest valid file still present with sha
  assert.ok(manifest.evidence.some((e) => e.id && e.exists === true && /^[0-9a-f]{64}$/.test(e.sha256)));
  // credential locations whitelist only, no secret-bearing fields
  for (const c of manifest.credentialsLocations) {
    for (const k of Object.keys(c)) assert.equal(["name", "purpose", "location", "exists", "valid", "twoFactor", "owner", "note"].includes(k), true, `unexpected credential field ${k}`);
    assert.equal(JSON.stringify(c).includes(SENTINEL), false);
  }
  const svc = manifest.credentialsLocations.find((c) => c.name === "服务A");
  assert.ok(svc && svc.valid === "有效（测试）" && svc.twoFactor === "本人处理");
  assert.equal(svc.value, undefined); assert.equal(svc.token, undefined);
  const npm = manifest.credentialsLocations.find((c) => c.name === "npm 登录凭据");
  assert.ok(npm && npm.exists === true && npm.location === path.join(homeDir, ".npmrc"));
  assert.ok(manifest.credentialsLocations.some((c) => c.name === "桌面 token 管理目录" && c.location === path.join(homeDir, "Desktop", "token管理")));
  // status.json on disk untouched (the generator is read-only for inputs)
  assert.equal(readJson(path.join(taskDir, "status.json")).current, status.current);
  // unit-level scrub / guard
  const scrubbed = scrubHandoffText(`token: ${SENTINEL} sk-abcdefghijklmnopqrstuv Bearer abcdefghijklmnop 正常中文`, 300);
  assert.equal(scrubbed.includes(SENTINEL), false);
  assert.equal(scrubbed.includes("sk-abcdefghijklmnopqrstuv"), false);
  assert.equal(scrubbed.includes("Bearer abcdefghijklmnop"), false);
  assert.ok(scrubbed.includes("正常中文"));
  assert.equal(findUnsafeHandoffContent("hello 中文 [REDACTED_TOKEN] " + "a".repeat(64)), null);
  assert.notEqual(findUnsafeHandoffContent(`leak ${SENTINEL}`), null);
  assert.throws(() => assertHandoffOutputClean(`leak sk-abcdefghijklmnopqrstuv`, {}), (e) => e.code === "handoff_output_secret_detected");
  assert.throws(() => assertHandoffOutputClean("ok", { leaked: `tok ${SENTINEL}` }), (e) => e.code === "handoff_output_secret_detected");
  assert.equal(assertHandoffOutputClean("ok 中文", { a: 1, sha256: "b".repeat(64) }), true);
  // sanitizeCredentialLocations drops all non-whitelisted fields
  const clean = sanitizeCredentialLocations([{ name: "n", location: "l", value: SENTINEL, secret: SENTINEL, nested: { x: 1 } }]);
  assert.deepEqual(Object.keys(clean[0]).sort(), ["location", "name", "twoFactor", "valid"].sort());
});

test("MUST-FIX-1 regression: real-style artifact names + titles containing token:/Bearer do not abort; real secret shapes still blocked", () => {
  const root = mkTmp(); const ws = path.join(root, "ws");
  const homeDir = path.join(root, "home"); fs.mkdirSync(homeDir, { recursive: true });
  const taskDir = path.join(ws, ".dsh", "tasks", "real-names");
  fs.mkdirSync(taskDir, { recursive: true });
  const titleWithTokens = "修复 token: abc 问题 Bearer abcdefghijkl 并清理";
  writeFile(taskDir, "status.json", JSON.stringify({ title: titleWithTokens, stage: "build", percent: 50, current: "处理 token: abc 问题与 Bearer abcdefghijkl", next: "回归 token: xyz 与真实密钥", watchSessionId: "r-real" }));
  writeFile(taskDir, "task.md", "# task\n");
  writeFile(taskDir, "work/gates/REVIEW-PLAN-context-handoff-r2.md", "# review plan r2\n");
  writeFile(taskDir, "work/evidence/PM-npm-test-1.log", "tests 504 pass 503\n");
  writeFile(taskDir, "work/evidence/HANDOFF-20261231-190000.md", "# archived handoff sample\n");
  const gen = generateHandoff({
    taskDir, workspaceDir: ws, rootId: "r-real", oldTitle: titleWithTokens, newTitle: `${titleWithTokens}-20261231`,
    now: new Date(NOW), route: ROUTE, prwHome: path.join(root, "prw"), dshHome: root, homeDir, write: false,
  });
  assert.equal(gen.ok, true);
  const md = gen.markdown; const manifest = gen.manifest;
  const mdText = md; const jsonText = JSON.stringify(manifest);
  assert.equal(findUnsafeHandoffContent(mdText), null);
  assert.equal(findUnsafeHandoffContent(jsonText), null);
  assert.equal(mdText.includes("token: abc"), false, "raw token: abc must be scrubbed from markdown");
  assert.equal(mdText.includes("token: xyz"), false);
  assert.equal(mdText.includes("Bearer abcdefghijkl"), false);
  assert.equal(mdText.includes("[REDACTED_TOKEN]"), true);
  assert.ok(mdText.includes("修复") && mdText.includes("问题"), "normal title words stay readable");
  assert.equal(manifest.newTitle.includes("token:"), false, "newTitle in manifest must be scrubbed");
  assert.equal(manifest.oldTitle.includes("token:"), false, "oldTitle in manifest must be scrubbed");
  assert.equal(manifest.oldTitle.includes("Bearer abcdefghijkl"), false);
  // 9 sections
  for (let n = 0; n <= 8; n++) assert.match(mdText, new RegExp("^## " + n + "\\. ", "m"));
  // realistic names appear verbatim in file bus, links exist, hashes valid
  const rels = manifest.files.map((f) => f.relPath);
  for (const name of ["work/gates/REVIEW-PLAN-context-handoff-r2.md", "work/evidence/PM-npm-test-1.log", "work/evidence/HANDOFF-20261231-190000.md"]) {
    assert.ok(rels.includes(name), `${name} must be listed in the file bus`);
    const f = manifest.files.find((x) => x.relPath === name);
    assert.match(f.sha256, /^[0-9a-f]{64}$/);
    assert.equal(f.sha256, createHash("sha256").update(fs.readFileSync(f.path)).digest("hex"));
    assert.equal(linksIn(mdText).some((l) => l.target === name), true, `${name} must be linked`);
    assert.equal(fs.existsSync(path.resolve(taskDir, name)), true);
  }
  // write:true also succeeds on the realistic fixture
  const written = generateHandoff({
    taskDir, workspaceDir: ws, rootId: "r-real", oldTitle: titleWithTokens, newTitle: `${titleWithTokens}-20261231`,
    now: new Date(NOW), route: ROUTE, prwHome: path.join(root, "prw"), dshHome: root, homeDir, write: true,
  });
  assert.equal(written.wrote, true);
  assert.equal(fs.readFileSync(written.handoffJson, "utf8").includes("token: abc"), false);
  // guard helper directly: normal names are not secrets
  for (const benign of ["REVIEW-PLAN-context-handoff-r2.md", "PM-npm-test-1.log", "HANDOFF-20261231-190000.md", "work/gates/REVIEW-PLAN-context-handoff-r2.md", "修复 [REDACTED_TOKEN] 的说明", "Bearer [REDACTED]"]) {
    assert.equal(findUnsafeHandoffContent(benign), null, `benign must not trip guard: ${benign}`);
  }
  // real secret shapes still detected
  for (const bad of ["sk-abcdefghijklmnopqrstuv", "ghp_" + "A".repeat(20), "npm_" + "A".repeat(12), "Bearer abcdefghijklmnop", SENTINEL, "api_key=Abcdef1234567890", "xoxb-abcdefghijklmnopqrstuv"]) {
    assert.notEqual(findUnsafeHandoffContent(bad), null, `secret shape must be detected: ${bad.slice(0, 12)}`);
  }
  assert.equal(scrubHandoffText("修复 token: abc 问题"), "修复 [REDACTED_TOKEN] 问题", "single placeholder bracket, no double nesting");
});

test("MUST-FIX-2 regression: Windows backslash paths with long snake_case/CamelCase dirs pass; sensitive-shaped file names skipped & counted", () => {
  const root = mkTmp();
  const ws = path.join(root, "My_Long_Project_Workspace_2026"); // upper+lower+digit+underscore: would look token-like if not path-aware
  const taskDir = path.join(ws, ".dsh", "tasks", "2026-12-31-task");
  fs.mkdirSync(taskDir, { recursive: true });
  const homeDir = path.join(root, "home"); fs.mkdirSync(homeDir, { recursive: true });
  writeFile(taskDir, "status.json", JSON.stringify({ title: "真实路径", stage: "build", percent: 60, current: "在 my_long_project_workspace_2026 中运行", next: "继续", watchSessionId: "r-path" }));
  writeFile(taskDir, "task.md", "# task\n");
  writeFile(taskDir, "work/gates/REVIEW-PLAN-context-handoff-r2.md", "# plan r2\n");
  writeFile(taskDir, "work/evidence/PM-npm-test-1.log", "ok\n");
  // names that look like tokens/keys must be skipped as sensitive (never listed, never emitted)
  const sensitiveNames = [
    "work/evidence/AbCdEfGhIjKlMnOpQrStUvWxYz0123456789.md",
    "work/evidence/985f634121e957f9c32dd0f0a1b2c3d4e5f60718.log",
    "work/evidence/sk-abcdefghijklmnop1234.md",
    "work/evidence/ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.md",
  ];
  for (const rel of sensitiveNames) writeFile(taskDir, rel, "sensitive-shape\n");
  // guard directly on Windows/backslash and POSIX/forward-slash paths
  const windowsDir = "C:\\Users\\me\\my_long_project_workspace_2026\\.dsh\\tasks\\2026-12-31-task";
  assert.equal(findUnsafeHandoffContent("任务目录：`" + windowsDir + "`"), null);
  assert.equal(findUnsafeHandoffContent("C:\\Users\\me\\My_Long_Project_Workspace_2026\\.dsh\\x"), null);
  assert.equal(findUnsafeHandoffContent("C:/Users/me/My_Long_Project_Workspace_2026/.dsh/x"), null);
  assert.equal(findUnsafeHandoffContent(JSON.stringify({ taskDir: "C:\\Users\\me\\My_Long_Project_Workspace_2026\\x" })), null);
  assert.equal(findUnsafeHandoffContent("my_long_project_workspace_2026"), null);
  assert.equal(scrubHandoffText("my_long_project_workspace_2026"), "my_long_project_workspace_2026", "plain lowercase snake_case is not a secret token");
  assert.equal(scrubHandoffText("deepseek_harness_default_workspace"), "deepseek_harness_default_workspace");
  // end-to-end generateHandoff on the backslash path (write:false and write:true)
  const gen = generateHandoff({
    taskDir, workspaceDir: ws, rootId: "r-path", oldTitle: "旧", newTitle: "新-20261231", now: new Date(NOW), route: ROUTE,
    prwHome: path.join(root, "prw"), dshHome: root, homeDir, write: false,
  });
  assert.equal(gen.ok, true);
  assert.equal(gen.taskDir, path.resolve(taskDir));
  const md = gen.markdown; const manifest = gen.manifest;
  for (let n = 0; n <= 8; n++) assert.match(md, new RegExp("^## " + n + "\\. ", "m"));
  assert.equal(findUnsafeHandoffContent(md), null);
  assert.equal(findUnsafeHandoffContent(JSON.stringify(manifest)), null);
  assert.ok(manifest.files.some((f) => f.relPath === "work/gates/REVIEW-PLAN-context-handoff-r2.md"));
  assert.ok(manifest.files.some((f) => f.relPath === "work/evidence/PM-npm-test-1.log"));
  for (const rel of ["work/gates/REVIEW-PLAN-context-handoff-r2.md", "work/evidence/PM-npm-test-1.log"]) {
    const f = manifest.files.find((x) => x.relPath === rel);
    assert.match(f.sha256, /^[0-9a-f]{64}$/);
    assert.equal(linksIn(md).some((l) => l.target === rel), true);
    assert.equal(fs.existsSync(path.resolve(taskDir, rel)), true);
  }
  const allRel = JSON.stringify(manifest.files);
  for (const rel of sensitiveNames) {
    assert.equal(manifest.files.some((f) => f.relPath === rel), false, `${rel} must be skipped`);
    assert.equal(md.includes(rel), false, `${rel} must not appear in markdown`);
    assert.equal(allRel.includes(path.posix.basename(rel).slice(0, 12)), false, "sensitive-shaped names must not appear in files JSON");
  }
  const scan = scanTaskFiles(taskDir);
  assert.ok(scan.skipped.sensitive >= sensitiveNames.length, `expected >= ${sensitiveNames.length} sensitive skips, got ${scan.skipped.sensitive}`);
  // write:true succeeds too (raw absolute Windows paths inside JSON must not trip the guard)
  const written = generateHandoff({
    taskDir, workspaceDir: ws, rootId: "r-path", oldTitle: "旧", newTitle: "新-20261231", now: new Date(NOW), route: ROUTE,
    prwHome: path.join(root, "prw"), dshHome: root, homeDir, write: true,
  });
  assert.equal(written.wrote, true);
  const mdOut = fs.readFileSync(written.handoffFile, "utf8"); const jsonOut = fs.readFileSync(written.handoffJson, "utf8");
  assert.equal(findUnsafeHandoffContent(mdOut), null);
  assert.equal(findUnsafeHandoffContent(jsonOut), null);
  for (const rel of sensitiveNames) assert.equal(mdOut.includes(path.posix.basename(rel).slice(0, 12)), false);
  // real secret shapes still detected after rule tightening
  for (const bad of ["sk-abcdefghijklmnop1234", "ghp_" + "A".repeat(20), "npm_" + "A".repeat(12), SENTINEL, "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789", "985f634121e957f9c32dd0f0a1b2c3d4e5f60718", "Bearer abcdefghijklmnop", "TOPSECRET_DATA_" + "A".repeat(12)]) {
    assert.notEqual(findUnsafeHandoffContent(bad), null, `secret shape must be detected: ${bad.slice(0, 16)}`);
    assert.equal(scrubHandoffText(bad, 200).includes(bad), false, `secret shape must be scrubbed: ${bad.slice(0, 16)}`);
  }
  assert.equal(scrubHandoffText("AbCdEfGhIjKlMnOpQrStUvWxYz0123456789==", 200), "[REDACTED_TOKEN]", "base64 padding leaves no trailing ==");
});

// ============================================================================
// 3. controller / flow (fake ctx + fake agents/sessionTitle/agentPresets/tokenMeter)
// ============================================================================

function makeControllerEnv(opts = {}) {
  const root = mkTmp();
  const workspace = opts.workspace || path.join(root, "ws"); fs.mkdirSync(workspace, { recursive: true });
  const prwHome = path.join(root, "prw"); fs.mkdirSync(prwHome, { recursive: true });
  const homeDir = path.join(root, "home"); fs.mkdirSync(homeDir, { recursive: true });
  const projcacheDir = path.join(root, "projcache"); fs.mkdirSync(projcacheDir, { recursive: true });
  const dshHome = root;
  const nowRef = { t: opts.now ?? NOW };
  const state = {
    pressure: opts.pressure ?? { pressureTokens: 1000000, contextWindow: 2000000 },
    pressureFn: null, route: opts.route ?? ROUTE,
    createCalls: [], mountCalls: [], renameCalls: [], disposed: [], followups: [], logs: [], sequence: [],
    createCount: 0, createImpl: null, renameImpl: null, newFollowupThrows: false, onFollowup: null,
  };
  const titleMap = new Map();
  const agentsMap = new Map();
  const sessionsMap = new Map();
  const childrenOf = new Map();

  function registerSession(agent) {
    sessionsMap.set(agent.id, { id: agent.id, header: agent.session.header, agent });
    const parent = agent.session.header.parentSession;
    if (parent) childrenOf.set(agent.id, agentsMap.get(parent) ?? null);
  }
  function makeAgent({ id, title = "", preset = "prw-lead", status = "idle", parentSession = null, origin = null, cwd = workspace }) {
    const agent = {
      id, status,
      session: { id, header: { id, agentPreset: preset, cwd, ...(parentSession ? { parentSession } : {}), ...(origin ? { origin } : {}) } },
      ctx: {},
      model: { current: () => state.route },
      followups: [],
      followup(msg) {
        agent.followups.push(msg);
        state.followups.push({ agentId: agent.id, msg });
        if (state.onFollowup) state.onFollowup(agent, msg);
      },
    };
    titleMap.set(id, title);
    agentsMap.set(id, agent);
    registerSession(agent);
    return agent;
  }

  const sessionTitle = {
    get(session) { const id = session && session.header && session.header.id; const t = titleMap.get(id); return typeof t === "string" && t ? { title: t } : undefined; },
    rename(session, title) {
      state.renameCalls.push({ session, title });
      state.sequence.push("rename");
      if (state.renameImpl) { const override = state.renameImpl(session, title); if (override !== undefined) return override; }
      const norm = normalizeTitleText(title);
      if (!norm) { const e = new Error("empty title"); e.name = "SessionTitleInvalidError"; throw e; }
      if (!agentsMap.has(session.header.id)) throw new Error("session is not live");
      const stored = Buffer.byteLength(norm, "utf8") > (opts.maxTitleBytes || 80) ? norm : norm;
      titleMap.set(session.header.id, stored);
      return { title: stored, source: { kind: "user" } };
    },
  };
  const agentPresets = {
    async resolve(id) { if (id !== "prw-lead") throw new Error("unknown preset"); return opts.resolveResult ?? { id: "prw-lead" }; },
    async mount(agentCtx, id) { state.mountCalls.push({ agentCtx, id }); if (state.mountImpl) return state.mountImpl(agentCtx, id); return { id }; },
    composedPreset() { return undefined; },
  };
  const agents = {
    get(id) { return agentsMap.get(id); },
    async create(options) {
      state.createCalls.push(options);
      if (state.createImpl) { const r = await state.createImpl(options); if (r !== undefined) return r; }
      const newId = `session-new-${++state.createCount}`;
      const newAgent = {
        id: newId, status: "idle",
        session: { id: newId, header: { id: newId, agentPreset: (options && options.meta && options.meta.agentPreset) || "prw-lead", cwd: options && options.meta && options.meta.cwd } },
        ctx: {},
        model: { current: () => ({ ...(options && options.agentOptions ? options.agentOptions : state.route) }) },
        followups: [],
        followup(msg) {
          newAgent.followups.push(msg);
          state.followups.push({ agentId: newId, msg });
          if (state.onFollowup) state.onFollowup(newAgent, msg);
          if (state.newFollowupThrows) throw new Error("followup boom");
        },
      };
      if (options && typeof options.setup === "function") await options.setup({ id: newId, kind: "new-agent-ctx" });
      titleMap.set(newId, "");
      agentsMap.set(newId, newAgent);
      registerSession(newAgent);
      const handle = {
        agent: newAgent,
        async dispose() { state.disposed.push(newId); state.sequence.push("dispose"); agentsMap.delete(newId); sessionsMap.delete(newId); titleMap.delete(newId); },
      };
      return handle;
    },
  };
  const tokenMeter = {
    contextPressure(session) {
      if (state.tokenMeterThrows) throw new Error("meter boom");
      if (state.pressureFn) return state.pressureFn(session);
      return state.pressure;
    },
  };
  const workingDirectory = { get: (s) => (s && s.header && typeof s.header.cwd === "string" ? s.header.cwd : null), defaultDirectory: workspace };
  const sessions = { get: (id) => sessionsMap.get(id), list: () => [...sessionsMap.values()] };
  const subagents = { rootOf: (a) => { if (!a) return null; const parent = a.session && a.session.header && a.session.header.parentSession; return parent ? (agentsMap.get(parent) ?? a) : (agentsMap.get(a.id) ?? a); } };
  const services = { tokenMeter, agents, agentPresets, sessionTitle, workingDirectory, sessions, subagents };

  const listeners = new Map();
  const effects = [];
  const ctx = {
    logger: { info() {}, warn() {} },
    on(event, fn) { const l = listeners.get(event) ?? []; l.push(fn); listeners.set(event, l); return () => { const i = l.indexOf(fn); if (i >= 0) l.splice(i, 1); }; },
    effect(fn) { effects.push(fn); return () => {}; },
    get(name) { return services[name]; },
    inject() { return () => {}; },
  };

  const rootId = opts.rootId ?? "session-root-1";
  const rootAgent = makeAgent({ id: rootId, title: opts.rootTitle ?? "原标题" });
  makeAgent({ id: "session-child-1", preset: "prw-lead", parentSession: rootId });
  makeAgent({ id: "session-daily-1", preset: "daily-mode" });
  makeAgent({ id: "session-other-1", preset: "standard" });

  const handle = installContextHandoff(ctx, {
    prwHome, now: () => nowRef.t, isAllowed: opts.isAllowed ?? (() => true), log: (m) => state.logs.push(String(m)),
    dshHome, homeDir, projcacheDir, maxTitleBytes: opts.maxTitleBytes, credentialHints: opts.credentialHints,
    routeOf: opts.routeOf ?? ((agent) => state.route),
  });
  async function emitStopping(agent = rootAgent) {
    const fns = listeners.get("agent/turn-stopping") ?? [];
    return Promise.all(fns.map((fn) => Promise.resolve(fn({ agent, turn: 1 }))));
  }
  async function emitStatus(status, agent = rootAgent) {
    const fns = listeners.get("agent/status") ?? [];
    return Promise.all(fns.map((fn) => Promise.resolve(fn({ agent, status }))));
  }
  function bindTask(extra = {}) {
    const taskDir = path.join(workspace, ".dsh", "tasks", "demo-task");
    fs.mkdirSync(taskDir, { recursive: true });
    if (!fs.existsSync(path.join(taskDir, "status.json"))) {
      fs.writeFileSync(path.join(taskDir, "status.json"), JSON.stringify({ title: "Demo", stage: "build", percent: 30, current: "实现中", next: "继续测试", watchSessionId: rootId, ...extra }, null, 2), "utf8");
      fs.writeFileSync(path.join(taskDir, "task.md"), "# task\n", "utf8");
    }
    return taskDir;
  }
  return { root, workspace, prwHome, homeDir, dshHome, projcacheDir, nowRef, state, services, ctx, listeners, handle, rootAgent, agentsMap, sessionsMap, titleMap, makeAgent, bindTask, emitStopping, emitStatus };
}

test("controller success: turn-stopping migrates exactly once in order rename→persist→new followup→old followup", async () => {
  const env = makeControllerEnv();
  const taskDir = env.bindTask();
  const stateFile = contextHandoffPath(env.prwHome);
  env.state.onFollowup = (agent, msg) => {
    const state = readJson(stateFile);
    if (agent.id.startsWith("session-new-")) {
      env.state.sequence.push("new-followup");
      assert.ok(state.migratedRoots[env.rootAgent.id], "migrated state must already be persisted before the new session is woken");
      assert.equal(state.migratedRoots[env.rootAgent.id].newSessionId, agent.id);
      assert.equal(state.migratedRoots[env.rootAgent.id].followupDelivered, false);
      assert.equal(state.migratedRoots[env.rootAgent.id].title, "原标题-20261231");
    } else {
      env.state.sequence.push("old-followup");
      assert.equal(state.migratedRoots[env.rootAgent.id].followupDelivered, true);
    }
  };
  env.state.renameImpl = () => {
    assert.equal(fs.existsSync(stateFile), false, "migrated state must NOT exist yet at rename time");
    return undefined;
  };
  const results = await env.emitStopping();
  assert.equal(results.length, 1);
  assert.equal(results[0].ok, true);
  assert.equal(results[0].newSessionId, "session-new-1");
  assert.equal(results[0].newTitle, "原标题-20261231");
  assert.deepEqual(env.state.sequence, ["rename", "new-followup", "old-followup"]);
  // agents.create args and preset mounting
  assert.equal(env.state.createCalls.length, 1);
  const call = env.state.createCalls[0];
  assert.deepEqual(call.meta, { cwd: env.workspace, agentPreset: "prw-lead" });
  assert.deepEqual(call.agentOptions, { provider: ROUTE.provider, model: ROUTE.model });
  assert.deepEqual(Object.keys(call.agentOptions).sort(), ["model", "provider"], "same model, no extra overrides");
  assert.equal(typeof call.setup, "function");
  assert.equal(env.state.mountCalls.length, 1);
  assert.equal(env.state.mountCalls[0].id, "prw-lead");
  assert.equal(env.state.mountCalls[0].agentCtx.id, "session-new-1");
  // rename
  assert.equal(env.state.renameCalls.length, 1);
  assert.equal(env.state.renameCalls[0].title, "原标题-20261231");
  assert.equal(env.state.renameCalls[0].session.header.id, "session-new-1");
  assert.equal(env.titleMap.get("session-new-1"), "原标题-20261231");
  // new session followup: minimal path + summary only
  const newAgent = env.agentsMap.get("session-new-1");
  assert.equal(newAgent.followups.length, 1);
  const nm = newAgent.followups[0];
  assert.equal(nm.role, "user"); assert.equal(nm.source.kind, "prw-handoff");
  assert.equal(typeof nm.id, "string"); assert.ok(nm.id.length > 0);
  const nText = nm.content[0].text;
  assert.ok(nText.includes(path.join(taskDir, "HANDOFF.md")), "new prompt contains HANDOFF path");
  assert.ok(nText.includes(path.join(taskDir, "HANDOFF.json")));
  assert.ok(nText.includes("原标题"));
  assert.ok(nText.length < 1500, `new prompt too long: ${nText.length}`);
  assert.equal(nText.includes("# task"), false, "must not embed task file contents");
  assert.equal(nText.includes("实现中"), false);
  // old session followup: visible notice with new title/id/paths and no-auto-switch disclaimer
  const oldAgent = env.rootAgent;
  assert.equal(oldAgent.followups.length, 1);
  const om = oldAgent.followups[0];
  assert.equal(om.source.kind, "prw-handoff");
  const oText = om.content[0].text;
  assert.ok(oText.includes("原标题-20261231"));
  assert.ok(oText.includes("session-new-1"));
  assert.ok(oText.includes(path.join(taskDir, "HANDOFF.md")));
  assert.ok(oText.includes("不会自动切换"));
  assert.ok(oText.includes("旧会话已保留"));
  // state file
  const state = readJson(stateFile);
  assert.equal(state.migratedRoots[env.rootAgent.id].newSessionId, "session-new-1");
  assert.equal(state.migratedRoots[env.rootAgent.id].oldTitle, "原标题");
  assert.equal(state.migratedRoots[env.rootAgent.id].followupDelivered, true);
  assert.equal(state.migratedRoots[env.rootAgent.id].workspace, env.workspace);
  assert.equal(state.migratedRoots[env.rootAgent.id].taskDir, taskDir);
  assert.equal(state.lastHandoff.rootId, env.rootAgent.id);
  assert.equal(state.lastHandoff.newSessionId, "session-new-1");
  assert.equal(state.failures[env.rootAgent.id], undefined);
  // PROJECT-LOG append
  const logLines = fs.readFileSync(path.join(taskDir, "PROJECT-LOG.jsonl"), "utf8").trim().split(/\r?\n/).map((l) => JSON.parse(l));
  assert.equal(logLines.length, 1);
  assert.equal(logLines[0].type, "handoff"); assert.equal(logLines[0].actor, "PRW");
  assert.equal(logLines[0].data.ok, true); assert.equal(logLines[0].data.newSessionId, "session-new-1");
  assert.equal(logLines[0].evidence, "HANDOFF.json");
  // idle event after success does not duplicate
  await env.emitStatus("idle");
  await env.emitStopping();
  assert.equal(env.state.createCalls.length, 1, "once-only: second boundary must not create another session");
  assert.equal(env.state.renameCalls.length, 1);
  assert.equal(env.rootAgent.followups.length, 1);
  // manual migrate-now after success refuses (already migrated) and creates nothing
  const again = await env.handle.migrateNow(env.rootAgent);
  assert.equal(again.ok, false); assert.equal(again.code, "handoff_already_migrated"); assert.equal(again.statusCode, 409);
  assert.equal(env.state.createCalls.length, 1);
});

test("controller: only safe boundaries trigger; running/non-PRW/child/other preset are skipped", async () => {
  const env = makeControllerEnv();
  assert.deepEqual([...env.listeners.keys()].sort(), ["agent/status", "agent/turn-stopping"], "handoff installs only status + turn-stopping listeners");
  // running status does not trigger; no other event exists to trigger mid-turn
  await env.emitStatus("running");
  await env.emitStatus("running", env.rootAgent);
  assert.equal(env.state.createCalls.length, 0);
  // child / daily / other preset never trigger even at high pressure and idle
  const child = env.agentsMap.get("session-child-1");
  const daily = env.agentsMap.get("session-daily-1");
  const other = env.agentsMap.get("session-other-1");
  await env.emitStopping(child); await env.emitStopping(daily); await env.emitStopping(other);
  await env.emitStatus("idle", child); await env.emitStatus("idle", daily); await env.emitStatus("idle", other);
  assert.equal(env.state.createCalls.length, 0);
  // a daily-mode agent that is a root with no parent still skipped
  const dailyRoot = env.makeAgent({ id: "session-daily-root", preset: "daily-mode", title: "日常" });
  await env.emitStopping(dailyRoot); await env.emitStatus("idle", dailyRoot);
  assert.equal(env.state.createCalls.length, 0);
  // unknown/not-allowed consent gate
  const env2 = makeControllerEnv({ isAllowed: () => false });
  await env2.emitStopping(); await env2.emitStatus("idle");
  assert.equal(env2.state.createCalls.length, 0);
  // idle boundary alone triggers for PRW root
  await env.emitStatus("idle");
  assert.equal(env.state.createCalls.length, 1);
  assert.equal(env.state.renameCalls[0].title, "原标题-20261231");
});

test("controller: threshold boundary, contextWindow clamp, missing pressure, disabled and manual migrate-now", async () => {
  // below threshold -> no migration
  const env = makeControllerEnv({ pressure: { pressureTokens: 999999, contextWindow: 2000000 } });
  const r0 = await env.emitStopping();
  assert.equal(r0[0].ok, false); assert.equal(r0[0].skipped, "below_threshold");
  assert.equal(env.state.createCalls.length, 0);
  assert.equal(fs.existsSync(contextHandoffPath(env.prwHome)), false);
  // exactly at threshold -> migrates
  env.state.pressure = { pressureTokens: 1000000, contextWindow: 2000000 };
  const r1 = await env.emitStopping();
  assert.equal(r1[0].ok, true);
  assert.equal(env.state.createCalls.length, 1);
  // small contextWindow: effective = min(threshold, window)
  const envSmall = makeControllerEnv({ pressure: { pressureTokens: 127999, contextWindow: 128000 } });
  const rs0 = await envSmall.emitStopping();
  assert.equal(rs0[0].ok, false); assert.equal(rs0[0].skipped, "below_threshold");
  envSmall.state.pressure = { pressureTokens: 128000, contextWindow: 128000 };
  const rs1 = await envSmall.emitStopping();
  assert.equal(rs1[0].ok, true);
  assert.equal(envSmall.state.createCalls.length, 1);
  // missing pressure fields never trigger
  const envMissing = makeControllerEnv({ pressure: {} });
  const rm = await envMissing.emitStopping();
  assert.equal(rm[0].ok, false); assert.equal(rm[0].skipped, "no_pressure_data");
  assert.equal(envMissing.state.createCalls.length, 0);
  // disabled: auto does not migrate but view still says threshold reached; manual migrate-now works when idle
  const envDis = makeControllerEnv();
  setHandoffSettings(envDis.prwHome, { enabled: false }, { now: NOW });
  const rd = await envDis.emitStopping();
  assert.equal(rd[0].ok, false); assert.equal(rd[0].skipped, "disabled");
  assert.equal(envDis.state.createCalls.length, 0);
  const view = viewHandoffStatus({ prwHome: envDis.prwHome, rootId: envDis.rootAgent.id, pressure: envDis.state.pressure, now: NOW });
  assert.equal(view.enabled, false); assert.equal(view.thresholdReached, true); assert.equal(view.reason, "disabled");
  const man = await envDis.handle.migrateNow(envDis.rootAgent);
  assert.equal(man.ok, true);
  assert.equal(envDis.state.createCalls.length, 1);
  // manual migrate-now rejects when the old root is running; no side effects
  const envBusy = makeControllerEnv();
  envBusy.rootAgent.status = "running";
  const busy = await envBusy.handle.migrateNow(envBusy.rootAgent);
  assert.equal(busy.ok, false); assert.equal(busy.code, "handoff_agent_busy"); assert.equal(busy.statusCode, 409);
  assert.equal(envBusy.state.createCalls.length, 0);
  assert.equal(envBusy.state.renameCalls.length, 0);
  assert.equal(envBusy.state.followups.length, 0);
  assert.equal(fs.existsSync(contextHandoffPath(envBusy.prwHome)), false);
});

test("controller: no bound task -> fallback handoff-<root> dir, no fabricated status.json; manual migrate works", async () => {
  const env = makeControllerEnv();
  env.rootAgent.status = "idle";
  const res = await env.handle.migrateNow(env.rootAgent);
  assert.equal(res.ok, true);
  const fallbackDir = path.join(env.workspace, ".dsh", "tasks", fallbackHandoffDirName(env.rootAgent.id));
  assert.equal(res.taskDir, fallbackDir);
  assert.equal(res.handoffFile, path.join(fallbackDir, "HANDOFF.md"));
  assert.equal(fs.existsSync(path.join(fallbackDir, "HANDOFF.md")), true);
  assert.equal(fs.existsSync(path.join(fallbackDir, "HANDOFF.json")), true);
  assert.equal(fs.existsSync(path.join(fallbackDir, "status.json")), false, "must not fabricate status.json");
  assert.equal(fs.existsSync(path.join(fallbackDir, "task.md")), false);
  assert.equal(fs.existsSync(path.join(fallbackDir, "PROJECT-LOG.jsonl")), false);
  // manual migrate-now while running again is refused before any check of migrated
  env.rootAgent.status = "running";
  const again = await env.handle.migrateNow(env.rootAgent);
  assert.equal(again.code, "handoff_agent_busy");
  assert.equal(env.state.createCalls.length, 1);
});

test("controller: errors never reject out of the event handler; create failure keeps old session and records failure", async () => {
  const env = makeControllerEnv();
  env.state.tokenMeterThrows = true;
  const r = await env.emitStopping();
  assert.equal(r[0].ok, false); assert.equal(env.state.createCalls.length, 0);
  env.state.tokenMeterThrows = false;
  env.state.createImpl = async () => { throw new Error("create boom"); };
  const r2 = await env.emitStopping();
  assert.equal(r2[0].ok, false); assert.equal(r2[0].code, "handoff_failed");
  assert.equal(env.state.createCalls.length, 1);
  assert.equal(env.state.disposed.length, 0);
  const state = readJson(contextHandoffPath(env.prwHome));
  assert.equal(state.migratedRoots[env.rootAgent.id], undefined);
  assert.equal(state.failures[env.rootAgent.id].count, 1);
  assert.equal(state.failures[env.rootAgent.id].halted, false);
  assert.equal(env.rootAgent.followups.length, 1);
  assert.ok(env.rootAgent.followups[0].content[0].text.includes("自动搬家失败"));
  assert.ok(env.rootAgent.followups[0].content[0].text.includes("旧会话已保留"));
  assert.ok(env.rootAgent.followups[0].content[0].text.includes("create boom"));
  // missing agentPresets service -> handled failure, no create
  delete env.services.agentPresets;
  env.nowRef.t = NOW + 6 * 60 * 1000;
  const r3 = await env.emitStopping();
  assert.equal(r3[0].ok, false); assert.equal(r3[0].code, "handoff_preset_unavailable");
  assert.equal(env.state.createCalls.length, 1);
});

test("controller: rename throw / rename mismatch / title exhausted -> dispose new session, keep old, no migrated state", async () => {
  // rename throws
  const env = makeControllerEnv();
  env.state.renameImpl = () => { throw new Error("rename boom"); };
  const r = await env.emitStopping();
  assert.equal(r[0].ok, false); assert.equal(r[0].code, "handoff_rename_failed");
  assert.equal(env.state.createCalls.length, 1);
  assert.deepEqual(env.state.disposed, ["session-new-1"]);
  assert.deepEqual(env.state.sequence, ["rename", "dispose"]);
  assert.equal(env.state.followups.filter((f) => f.agentId === "session-new-1").length, 0, "new session must not be woken");
  assert.equal(env.rootAgent.followups.length, 1);
  assert.ok(env.rootAgent.followups[0].content[0].text.includes("rename boom"));
  let state = readJson(contextHandoffPath(env.prwHome));
  assert.equal(state.migratedRoots[env.rootAgent.id], undefined);
  assert.equal(state.failures[env.rootAgent.id].code, "handoff_rename_failed");
  // rename returns a different title (e.g. truncation)
  const env2 = makeControllerEnv();
  env2.state.renameImpl = () => ({ title: "别的标题" });
  const r2 = await env2.emitStopping();
  assert.equal(r2[0].ok, false); assert.equal(r2[0].code, "handoff_rename_failed");
  assert.deepEqual(env2.state.disposed, ["session-new-1"]);
  assert.equal(env2.state.followups.filter((f) => f.agentId === "session-new-1").length, 0);
  state = readJson(contextHandoffPath(env2.prwHome));
  assert.equal(state.migratedRoots[env2.rootAgent.id], undefined);
  assert.equal(state.failures[env2.rootAgent.id].code, "handoff_rename_failed");
  // title exhausted: base + a..z all taken in the same workspace -> no create at all
  const env3 = makeControllerEnv();
  const base = "原标题-20261231";
  env3.makeAgent({ id: "session-dup-0", title: base });
  for (const c of "abcdefghijklmnopqrstuvwxyz") env3.makeAgent({ id: `session-dup-${c}`, title: base + c });
  const r3 = await env3.emitStopping();
  assert.equal(r3[0].ok, false); assert.equal(r3[0].code, "handoff_title_exhausted");
  assert.equal(env3.state.createCalls.length, 0, "exhausted title must not create a session");
  assert.equal(env3.state.renameCalls.length || 0, 0);
  assert.equal(env3.rootAgent.followups.length, 1);
  assert.ok(env3.rootAgent.followups[0].content[0].text.includes("handoff_title_exhausted"));
  state = readJson(contextHandoffPath(env3.prwHome));
  assert.equal(state.migratedRoots[env3.rootAgent.id], undefined);
  assert.equal(state.failures[env3.rootAgent.id].code, "handoff_title_exhausted");
  const taskDir = path.join(env3.workspace, ".dsh", "tasks", fallbackHandoffDirName(env3.rootAgent.id));
  assert.equal(fs.existsSync(path.join(taskDir, "HANDOFF.md")), false, "no HANDOFF when naming failed");
});

test("controller M1 persist failure: new session disposed, no new followup, no migrated, old session notified, state untouched", async () => {
  const env = makeControllerEnv();
  const stateFile = contextHandoffPath(env.prwHome);
  env.state.renameImpl = () => {
    // rename succeeds (default) but corrupt the state file before markHandoffSuccess runs
    fs.writeFileSync(stateFile, "{ corrupted after rename", "utf8");
    return undefined;
  };
  const r = await env.emitStopping();
  assert.equal(r[0].ok, false);
  assert.equal(r[0].committed, false);
  assert.equal(r[0].disposedNewSession, true);
  assert.equal(r[0].code, "context_handoff_corrupt");
  assert.deepEqual(env.state.disposed, ["session-new-1"]);
  assert.equal(env.state.followups.filter((f) => f.agentId === "session-new-1").length, 0, "new session must NOT be woken after persist failure");
  assert.equal(env.rootAgent.followups.length, 1);
  const text = env.rootAgent.followups[0].content[0].text;
  assert.ok(text.includes("自动搬家失败")); assert.ok(text.includes("旧会话已保留"));
  assert.equal(fs.readFileSync(stateFile, "utf8"), "{ corrupted after rename", "corrupt state must stay untouched");
  assert.equal(env.agentsMap.has("session-new-1"), false, "new session must be disposed");
  const failure = env.handle.failureFor(env.rootAgent.id);
  assert.equal(failure.code, "context_handoff_corrupt"); assert.equal(failure.count, 1);
});

test("controller M1 followup failure after commit: migrated kept, new session kept, partial-failure notice, no retry", async () => {
  const env = makeControllerEnv();
  env.state.newFollowupThrows = true;
  const r = await env.emitStopping();
  assert.equal(r[0].ok, false);
  assert.equal(r[0].code, "handoff_followup_failed");
  assert.equal(r[0].committed, true);
  assert.equal(r[0].newSessionId, "session-new-1");
  assert.equal(env.state.disposed.length, 0, "committed new session must not be disposed");
  assert.equal(env.agentsMap.has("session-new-1"), true);
  const state = readJson(contextHandoffPath(env.prwHome));
  assert.equal(state.migratedRoots[env.rootAgent.id].newSessionId, "session-new-1");
  assert.equal(state.migratedRoots[env.rootAgent.id].followupDelivered, false);
  assert.equal(state.failures[env.rootAgent.id].code, "handoff_followup_failed");
  assert.equal(env.rootAgent.followups.length, 1);
  const text = env.rootAgent.followups[0].content[0].text;
  assert.ok(text.includes("部分失败")); assert.ok(text.includes("session-new-1")); assert.ok(text.includes("原标题-20261231")); assert.ok(text.includes("HANDOFF.md"));
  assert.ok(text.includes("不会自动切换"));
  // later boundaries never repeat the migration
  env.state.newFollowupThrows = false;
  env.nowRef.t += 24 * 3600 * 1000;
  await env.emitStopping();
  await env.emitStatus("idle");
  assert.equal(env.state.createCalls.length, 1);
  assert.equal(env.state.renameCalls.length, 1);
});

test("controller cooldown/halt: 5min then 10min backoff, halted after 3, settings reset clears failure and allows retry", async () => {
  const env = makeControllerEnv();
  env.state.renameImpl = () => { throw new Error("boom"); };
  await env.emitStopping();
  assert.equal(env.state.createCalls.length, 1);
  let f = env.handle.failureFor(env.rootAgent.id);
  assert.equal(f.count, 1); assert.equal(f.halted, false);
  // within cooldown: skipped, no attempt
  await env.emitStopping();
  assert.equal(env.state.createCalls.length, 1);
  env.nowRef.t += failureCooldownMs(1) - 1;
  await env.emitStopping();
  assert.equal(env.state.createCalls.length, 1);
  // after cooldown: second attempt fails -> count 2, next cooldown 10min
  env.nowRef.t += 1;
  await env.emitStopping();
  assert.equal(env.state.createCalls.length, 2);
  f = env.handle.failureFor(env.rootAgent.id);
  assert.equal(f.count, 2);
  env.nowRef.t += failureCooldownMs(2) - 1;
  await env.emitStopping();
  assert.equal(env.state.createCalls.length, 2);
  env.nowRef.t += 1;
  await env.emitStopping();
  assert.equal(env.state.createCalls.length, 3);
  f = env.handle.failureFor(env.rootAgent.id);
  assert.equal(f.count, 3); assert.equal(f.halted, true);
  // halted: no automatic retry even much later
  env.nowRef.t += 7 * 24 * 3600 * 1000;
  const halted = await env.emitStopping();
  assert.equal(halted[0].ok, false); assert.equal(halted[0].skipped, "failure_halted");
  assert.equal(env.state.createCalls.length, 3);
  // set-settings clears persisted failure; clearFailure clears the in-memory mirror
  setHandoffSettings(env.prwHome, { thresholdTokens: 1000000 }, { rootId: env.rootAgent.id, now: env.nowRef.t });
  env.handle.clearFailure(env.rootAgent.id);
  assert.equal(readHandoffState(env.prwHome).config.failures[env.rootAgent.id], undefined);
  env.state.renameImpl = null;
  const ok = await env.emitStopping();
  assert.equal(ok[0].ok, true);
  assert.equal(env.state.createCalls.length, 4);
  const state = readJson(contextHandoffPath(env.prwHome));
  assert.equal(state.failures[env.rootAgent.id], undefined);
  assert.ok(state.migratedRoots[env.rootAgent.id]);
});

test("controller M3: corrupt state containing bad migrated entry blocks auto migration without touching disk", async () => {
  const env = makeControllerEnv();
  const goodMigrated = { newSessionId: "session-old-new", title: "原标题-20261231", oldTitle: "原标题", at: "2026-12-31T11:00:00.000Z", followupDelivered: true };
  fs.writeFileSync(contextHandoffPath(env.prwHome), JSON.stringify({ migratedRoots: { [env.rootAgent.id]: true } }), "utf8");
  const r = await env.emitStopping();
  assert.equal(r[0].ok, false); assert.equal(r[0].skipped, "config_corrupt");
  assert.equal(env.state.createCalls.length, 0);
  assert.equal(env.state.followups.length, 0, "no notification spam for corrupt config");
  assert.equal(fs.readFileSync(contextHandoffPath(env.prwHome), "utf8"), JSON.stringify({ migratedRoots: { [env.rootAgent.id]: true } }));
  // missing newSessionId in a migrated entry is equally corrupt and never re-migrates
  const { newSessionId, ...withoutId } = goodMigrated;
  fs.writeFileSync(contextHandoffPath(env.prwHome), JSON.stringify({ migratedRoots: { [env.rootAgent.id]: withoutId } }), "utf8");
  await env.emitStopping();
  assert.equal(env.state.createCalls.length, 0);
  assert.equal(env.state.renameCalls.length, 0);
  // manual migrate-now on corrupt state is refused too (no new session)
  const man = await env.handle.migrateNow(env.rootAgent);
  assert.equal(man.ok, false); assert.equal(man.code, "context_handoff_corrupt");
  assert.equal(env.state.createCalls.length, 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(contextHandoffPath(env.prwHome), "utf8")).migratedRoots[env.rootAgent.id], withoutId);
});

test("controller: concurrent triggers are deduped by inFlight; route missing fails safely", async () => {
  const env = makeControllerEnv();
  env.state.createImpl = async () => { await new Promise((r) => setTimeout(r, 15)); return undefined; };
  const [a, b] = await Promise.all([env.handle.maybeAuto(env.rootAgent, "turn-stopping"), env.handle.maybeAuto(env.rootAgent, "idle")]);
  assert.equal(env.state.createCalls.length, 1);
  const oks = [a, b].filter((x) => x && x.ok === true);
  const skipped = [a, b].filter((x) => x && x.skipped === "in_flight");
  assert.equal(oks.length, 1);
  assert.equal(skipped.length, 1);
  // route unknown -> failure, no create
  const env2 = makeControllerEnv({ routeOf: () => null });
  env2.state.route = null;
  const r = await env2.emitStopping();
  assert.equal(r[0].ok, false); assert.equal(r[0].code, "handoff_route_unknown");
  assert.equal(env2.state.createCalls.length, 0);
  assert.ok(env2.rootAgent.followups[0].content[0].text.includes("旧会话已保留"));
});

// ============================================================================
// 4. API handlers (hostCtx = controller env ctx)
// ============================================================================

function makeApiEnv(opts = {}) {
  const env = makeControllerEnv(opts);
  const api = createHandoffHandlers({ hostCtx: env.ctx, prwHome: env.prwHome, controller: env.handle, now: () => env.nowRef.t });
  return { ...env, api };
}
async function expectApiError(promise, { status, code }) {
  try { await promise; assert.fail("expected error"); }
  catch (e) {
    assert.equal(e.statusCode, status, `status ${e.statusCode} vs ${status}: ${e.message}`);
    if (code) assert.equal(e.code, code);
  }
}

test("API GET: read-only view, root/child scope, daily/non-PRW/unknown refused, no state file created", async () => {
  const env = makeApiEnv();
  const r = await env.api.getView(env.rootAgent.id);
  assert.equal(r.ok, true); assert.equal(r.rootId, env.rootAgent.id); assert.equal(r.writable, true);
  assert.equal(r.enabled, true); assert.equal(r.thresholdTokens, 1000000); assert.equal(r.minTokens, 64000); assert.equal(r.maxTokens, 2000000);
  assert.equal(r.thresholdReached, true); assert.equal(r.reason, "eligible"); assert.equal(r.latestHandoff, null); assert.equal(r.migrated, null); assert.equal(r.inFlight, false);
  assert.equal(r.pressureTokens, 1000000); assert.equal(r.contextWindow, 2000000); assert.equal(r.effectiveThreshold, 1000000);
  assert.equal(fs.existsSync(contextHandoffPath(env.prwHome)), false, "GET must not write state");
  assert.equal(env.state.createCalls.length, 0, "GET must not trigger migration");
  const child = await env.api.getView("session-child-1");
  assert.equal(child.writable, false); assert.equal(child.rootId, env.rootAgent.id); assert.equal(child.ok, true);
  for (const sid of ["session-daily-1", "session-other-1", "unknown", ""]) {
    await expectApiError(env.api.getView(sid), { status: 403, code: "handoff_scope_unavailable" });
  }
  // below threshold view
  env.state.pressure = { pressureTokens: 10, contextWindow: 2000000 };
  const low = await env.api.getView(env.rootAgent.id);
  assert.equal(low.thresholdReached, false); assert.equal(low.reason, "below_threshold");
  // pressure exception tolerated by GET
  env.state.tokenMeterThrows = true;
  const v = await env.api.getView(env.rootAgent.id);
  assert.equal(v.pressureTokens, null); assert.equal(v.thresholdReached, false);
});

test("API POST set-settings: live PRW root only, validation 400/403/409, persists and clears the root's failure", async () => {
  const env = makeApiEnv();
  // seed a failure for the root
  env.state.renameImpl = () => { throw new Error("boom"); };
  await env.emitStopping();
  assert.equal(env.state.createCalls.length, 1);
  env.state.renameImpl = null;
  assert.ok(readHandoffState(env.prwHome).config.failures[env.rootAgent.id]);
  // scope refusals (no writes)
  for (const sid of ["session-child-1", "session-daily-1", "session-other-1", "unknown", ""]) {
    await expectApiError(env.api.post({ sessionId: sid, action: "set-settings", thresholdTokens: 70000 }), { status: 403, code: "handoff_scope_unavailable" });
  }
  assert.equal(readHandoffState(env.prwHome).config.thresholdTokens, 1000000);
  // validation
  for (const bad of [63999, 2000001, 1.5, "1000", null, NaN]) {
    await expectApiError(env.api.post({ sessionId: env.rootAgent.id, action: "set-settings", thresholdTokens: bad }), { status: 400, code: "context_handoff_threshold_invalid" });
  }
  await expectApiError(env.api.post({ sessionId: env.rootAgent.id, action: "set-settings", enabled: "no" }), { status: 400, code: "context_handoff_enabled_invalid" });
  await expectApiError(env.api.post({ sessionId: env.rootAgent.id, action: "set-settings" }), { status: 400, code: "context_handoff_settings_empty" });
  await expectApiError(env.api.post({ sessionId: env.rootAgent.id, action: "nope" }), { status: 400, code: "context_handoff_action_invalid" });
  assert.equal(readHandoffState(env.prwHome).config.thresholdTokens, 1000000, "failed validation must not write");
  // root writes; extra client fields ignored; failure cleared
  let r = await env.api.post({ sessionId: env.rootAgent.id, action: "set-settings", thresholdTokens: 64000, enabled: false, rootId: "evil", enabled2: true, pressureTokens: 1 });
  assert.equal(r.ok, true); assert.equal(r.enabled, false); assert.equal(r.thresholdTokens, 64000);
  assert.equal(r.rootId, env.rootAgent.id); assert.equal(r.writable, true);
  let st = readHandoffState(env.prwHome);
  assert.equal(st.config.enabled, false); assert.equal(st.config.thresholdTokens, 64000);
  assert.equal(st.config.failures[env.rootAgent.id], undefined, "settings change clears root failure");
  assert.equal(st.config.migratedRoots[env.rootAgent.id], undefined);
  r = await env.api.post({ sessionId: env.rootAgent.id, action: "set-settings", thresholdTokens: 2000000 });
  assert.equal(r.enabled, false); assert.equal(r.thresholdTokens, 2000000);
  // corrupt state -> 409, bytes untouched
  fs.writeFileSync(contextHandoffPath(env.prwHome), "{bad state", "utf8");
  await expectApiError(env.api.post({ sessionId: env.rootAgent.id, action: "set-settings", thresholdTokens: 70000 }), { status: 409, code: "context_handoff_corrupt" });
  assert.equal(fs.readFileSync(contextHandoffPath(env.prwHome), "utf8"), "{bad state");
  const getCorrupt = await env.api.getView(env.rootAgent.id);
  assert.equal(getCorrupt.ok, true); assert.equal(getCorrupt.configStatus, "corrupt"); assert.equal(getCorrupt.enabled, true); assert.equal(getCorrupt.thresholdTokens, 1000000);
});

test("API POST migrate-now: root only, idle required, manual allowed when disabled, once-only, title exhausted, corrupt", async () => {
  // running -> 409 handoff_agent_busy with no side effects
  const busy = makeApiEnv();
  busy.rootAgent.status = "running";
  await expectApiError(busy.api.post({ sessionId: busy.rootAgent.id, action: "migrate-now" }), { status: 409, code: "handoff_agent_busy" });
  assert.equal(busy.state.createCalls.length, 0); assert.equal(busy.state.followups.length, 0);
  assert.equal(fs.existsSync(contextHandoffPath(busy.prwHome)), false);
  // child / daily / unknown are refused
  for (const sid of ["session-child-1", "session-daily-1", "unknown", ""]) {
    await expectApiError(busy.api.post({ sessionId: sid, action: "migrate-now" }), { status: 403, code: "handoff_scope_unavailable" });
  }
  // idle root, disabled -> manual migration still works (explicit user action)
  const env = makeApiEnv();
  setHandoffSettings(env.prwHome, { enabled: false }, { now: NOW });
  const ok = await env.api.post({ sessionId: env.rootAgent.id, action: "migrate-now", extra: "ignored" });
  assert.equal(ok.ok, true); assert.equal(ok.result.ok, true); assert.equal(ok.migrated.newSessionId, "session-new-1");
  assert.equal(ok.latestHandoff.newSessionId, "session-new-1"); assert.equal(ok.enabled, false);
  assert.equal(env.state.createCalls.length, 1);
  // second migrate-now -> already migrated
  await expectApiError(env.api.post({ sessionId: env.rootAgent.id, action: "migrate-now" }), { status: 409, code: "handoff_already_migrated" });
  assert.equal(env.state.createCalls.length, 1);
  // title exhausted through API
  const ex = makeApiEnv();
  const base = "原标题-20261231";
  ex.makeAgent({ id: "session-dup-0", title: base });
  for (const c of "abcdefghijklmnopqrstuvwxyz") ex.makeAgent({ id: `session-dup-${c}`, title: base + c });
  await expectApiError(ex.api.post({ sessionId: ex.rootAgent.id, action: "migrate-now" }), { status: 409, code: "handoff_title_exhausted" });
  assert.equal(ex.state.createCalls.length, 0);
  // followup failure after commit -> 409 handoff_followup_failed, new session & migrated kept
  const fu = makeApiEnv();
  fu.state.newFollowupThrows = true;
  await expectApiError(fu.api.post({ sessionId: fu.rootAgent.id, action: "migrate-now" }), { status: 409, code: "handoff_followup_failed" });
  assert.equal(fu.agentsMap.has("session-new-1"), true);
  assert.equal(readJson(contextHandoffPath(fu.prwHome)).migratedRoots[fu.rootAgent.id].newSessionId, "session-new-1");
  // corrupt config -> 409 and no create
  const cor = makeApiEnv();
  fs.writeFileSync(contextHandoffPath(cor.prwHome), "{bad", "utf8");
  await expectApiError(cor.api.post({ sessionId: cor.rootAgent.id, action: "migrate-now" }), { status: 409, code: "context_handoff_corrupt" });
  assert.equal(cor.state.createCalls.length, 0);
});

// ============================================================================
// 5. CLI (spawnSync node)
// ============================================================================

function runCli(args, { dshHome, home } = {}) {
  const env = { ...process.env, DSH_HOME: dshHome, USERPROFILE: home, HOME: home };
  const r = spawnSync(process.execPath, [BIN, ...args], { env, encoding: "utf8", timeout: 30000 });
  let json = null;
  try { json = JSON.parse(r.stdout); } catch { /* not json */ }
  let errJson = null;
  try { errJson = JSON.parse(r.stderr); } catch { /* not json */ }
  return { code: r.status, stdout: r.stdout, stderr: r.stderr, json, errJson, error: r.error };
}

test("CLI status: read-only defaults, --root view, corrupt fallback exit 0, invalid args exit 2", () => {
  const root = mkTmp(); const dshHome = path.join(root, "dsh"); const home = path.join(root, "home");
  fs.mkdirSync(dshHome, { recursive: true }); fs.mkdirSync(home, { recursive: true });
  const cfgFile = path.join(dshHome, "prw", "context-handoff.json");
  let r = runCli(["status", "--json"], { dshHome, home });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json.ok, true); assert.equal(r.json.configStatus, "missing");
  assert.equal(r.json.enabled, true); assert.equal(r.json.thresholdTokens, 1000000);
  assert.equal(r.json.minTokens, 64000); assert.equal(r.json.maxTokens, 2000000);
  assert.equal(fs.existsSync(cfgFile), false, "status must not create config");
  // seed config in prwHome (DSH_HOME/prw)
  const prwHome = path.join(dshHome, "prw");
  r = runCli(["settings", "--root", "root-1", "--threshold", "64000", "--enabled", "off", "--json"], { dshHome, home });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json.enabled, false); assert.equal(r.json.thresholdTokens, 64000);
  markHandoffSuccess(prwHome, { rootId: "root-1", newSessionId: "session-new-cli", newTitle: "测试-20261231", oldTitle: "测试", at: "2026-12-31T11:00:00.000Z", handoffFile: "/x/HANDOFF.md", handoffJson: "/x/HANDOFF.json", taskDir: "/x", workspace: "/ws" }, { now: NOW });
  r = runCli(["status", "--root", "root-1", "--json"], { dshHome, home });
  assert.equal(r.code, 0); assert.equal(r.json.enabled, false); assert.equal(r.json.thresholdTokens, 64000);
  assert.equal(r.json.migrated.newSessionId, "session-new-cli");
  assert.equal(r.json.latestHandoff.title, "测试-20261231");
  // human output
  r = runCli(["status", "--root", "root-1"], { dshHome, home });
  assert.equal(r.code, 0); assert.match(r.stdout, /已迁移/);
  // corrupt config: status exit 0 with fallback defaults and corrupt status, file unchanged
  fs.writeFileSync(cfgFile, "{bad cli config", "utf8");
  r = runCli(["status", "--json"], { dshHome, home });
  assert.equal(r.code, 0); assert.equal(r.json.configStatus, "corrupt"); assert.equal(r.json.enabled, true); assert.equal(r.json.thresholdTokens, 1000000);
  assert.equal(fs.readFileSync(cfgFile, "utf8"), "{bad cli config");
  // invalid root / unknown flag / unknown command
  for (const args of [["status", "--root", "bad root!"], ["status", "--nope"], ["nope"], ["status", "--json", "extra"]]) {
    r = runCli(args, { dshHome, home });
    assert.equal(r.code, 2, `${args.join(" ")} -> ${r.code} ${r.stderr}`);
  }
});

test("CLI settings: validation, refuse corrupt, exit codes 0/2 and file untouched on rejection", () => {
  const root = mkTmp(); const dshHome = path.join(root, "dsh"); const home = path.join(root, "home");
  fs.mkdirSync(dshHome, { recursive: true }); fs.mkdirSync(home, { recursive: true });
  const cfgFile = path.join(dshHome, "prw", "context-handoff.json");
  let r = runCli(["settings", "--root", "root-1", "--threshold", "70000", "--json"], { dshHome, home });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json.ok, true); assert.equal(r.json.thresholdTokens, 70000); assert.equal(r.json.enabled, true);
  assert.equal(readJson(cfgFile).thresholdTokens, 70000);
  r = runCli(["settings", "--root", "root-1", "--enabled", "off"], { dshHome, home });
  assert.equal(r.code, 0); assert.equal(readJson(cfgFile).enabled, false);
  const before = fs.readFileSync(cfgFile, "utf8");
  for (const args of [
    ["settings", "--root", "root-1", "--threshold", "63999"],
    ["settings", "--root", "root-1", "--threshold", "2000001"],
    ["settings", "--root", "root-1", "--threshold", "abc"],
    ["settings", "--root", "root-1", "--threshold", "100.5"],
    ["settings", "--root", "root-1", "--enabled", "maybe"],
    ["settings", "--root", "root-1"],
    ["settings", "--threshold", "70000"],
    ["settings", "--root", "bad root", "--threshold", "70000"],
    ["settings", "--root", "root-1", "--threshold", "70000", "--unknown"],
  ]) {
    r = runCli(args, { dshHome, home });
    assert.equal(r.code, 2, `${args.join(" ")} -> code ${r.code} stdout=${r.stdout} stderr=${r.stderr}`);
    assert.equal(fs.readFileSync(cfgFile, "utf8"), before, `${args.join(" ")} must not change the file`);
  }
  // json error shape on stderr
  r = runCli(["settings", "--root", "root-1", "--threshold", "1", "--json"], { dshHome, home });
  assert.equal(r.code, 2); assert.equal(r.errJson.ok, false);
  // corrupt config refused with exit 2 and file untouched
  fs.writeFileSync(cfgFile, "{bad", "utf8");
  r = runCli(["settings", "--root", "root-1", "--threshold", "70000"], { dshHome, home });
  assert.equal(r.code, 2); assert.equal(fs.readFileSync(cfgFile, "utf8"), "{bad");
  // help exit 2
  r = runCli(["--help"], { dshHome, home });
  assert.equal(r.code, 2); assert.match(r.stderr, /用法/);
  r = runCli(["help"], { dshHome, home });
  assert.equal(r.code, 2);
});

test("CLI migrate: --dry-run is read-only preview, --write creates HANDOFF only, projcache lookup, invalid flags exit 2", () => {
  const root = mkTmp(); const dshHome = path.join(root, "dsh"); const home = path.join(root, "home");
  fs.mkdirSync(path.join(dshHome, "storages", "session_projcache", "sessions"), { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  const ws = path.join(root, "ws"); fs.mkdirSync(ws, { recursive: true });
  const rootId = "session-cli-root-1";
  const cfgFile = path.join(dshHome, "prw", "context-handoff.json");
  // --dry-run with explicit workspace/title: nothing written
  let r = runCli(["migrate", "--root", rootId, "--dry-run", "--workspace", ws, "--title", "测试会话", "--json"], { dshHome, home });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json.ok, true); assert.equal(r.json.dryRun, true); assert.equal(r.json.wrote, false);
  const ymd = beijingYmd(new Date());
  assert.equal(r.json.newTitle, `测试会话-${ymd}`);
  assert.equal(typeof r.json.markdown, "string"); assert.match(r.json.markdown, /^## 0\. /m);
  assert.equal(r.json.manifest.schemaVersion, 1);
  const fallbackDir = path.join(ws, ".dsh", "tasks", `handoff-${rootId}`);
  assert.equal(fs.existsSync(fallbackDir), false, "dry-run must not create directories/files");
  assert.equal(fs.existsSync(path.join(ws, ".dsh", "tasks", "demo", "HANDOFF.md")), false, "dry-run must not write bound task HANDOFF");
  assert.equal(fs.existsSync(cfgFile), false, "dry-run must not touch config");
  // --write creates fallback HANDOFF.md/HANDOFF.json only; no session, no config, no status.json
  r = runCli(["migrate", "--root", rootId, "--write", "--workspace", ws, "--title", "测试会话", "--json"], { dshHome, home });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json.ok, true); assert.equal(r.json.wrote, true); assert.equal(r.json.dryRun, false);
  assert.equal(r.json.handoffFile, path.join(fallbackDir, "HANDOFF.md"));
  assert.equal(fs.existsSync(r.json.handoffFile), true);
  assert.equal(fs.existsSync(r.json.handoffJson), true);
  assert.equal(readJson(r.json.handoffJson).kind, "prw-context-handoff");
  assert.equal(fs.existsSync(path.join(fallbackDir, "status.json")), false);
  assert.equal(fs.existsSync(path.join(fallbackDir, "PROJECT-LOG.jsonl")), false);
  assert.equal(fs.existsSync(cfgFile), false);
  // second --write backs up the previous HANDOFF files
  r = runCli(["migrate", "--root", rootId, "--write", "--workspace", ws, "--title", "测试会话", "--json"], { dshHome, home });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json.backups.length, 2);
  // projcache lookup (no --workspace/--title): uses identity.cwd and title.val
  const projId = "session-cli-proj-1";
  writeFile(path.join(dshHome, "storages", "session_projcache", "sessions"), `${projId}.json`, "\uFEFF" + JSON.stringify({ version: 1, record: { identity: { cwd: ws }, rows: { title: { ver: 1, val: "旧会话名" }, workingDirectory: { val: ws } } } }));
  r = runCli(["migrate", "--root", projId, "--dry-run", "--json"], { dshHome, home });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json.newTitle, `旧会话名-${ymd}`);
  assert.equal(r.json.taskDir, path.join(ws, ".dsh", "tasks", `handoff-${projId}`));
  // flags errors
  for (const args of [
    ["migrate", "--root", rootId, "--workspace", ws, "--title", "x"],
    ["migrate", "--root", rootId, "--dry-run", "--write", "--workspace", ws],
    ["migrate", "--workspace", ws, "--dry-run"],
    ["migrate", "--root", "session-no-such", "--dry-run", "--json"],
    ["migrate", "--root", rootId, "--write", "--workspace", "relative/path"],
  ]) {
    r = runCli(args, { dshHome, home });
    assert.equal(r.code, 2, `${args.join(" ")} -> ${r.code}; stderr=${r.stderr.slice(0, 200)}`);
  }
  // no mode -> exit 2 with API hint
  r = runCli(["migrate", "--root", rootId], { dshHome, home });
  assert.equal(r.code, 2); assert.match(r.stderr, /migrate-now/);
  // bound task: --write writes into the bound task dir
  const boundId = "session-cli-bound-1";
  writeFile(ws, ".dsh/tasks/demo/status.json", JSON.stringify({ title: "Demo", stage: "x", percent: 1, next: "下一步", watchSessionId: boundId }));
  r = runCli(["migrate", "--root", boundId, "--write", "--workspace", ws, "--title", "绑定", "--json"], { dshHome, home });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json.taskDir, path.join(ws, ".dsh", "tasks", "demo"));
  assert.equal(fs.existsSync(path.join(ws, ".dsh", "tasks", "demo", "HANDOFF.md")), true);
});

// ============================================================================
// 6. host wiring (apply) compatibility
// ============================================================================

test("host wiring: apply registers turn-stopping + status listeners without changing existing listener counts", async () => {
  const iso = mkTmp("prw-handoff-iso-");
  const oldHome = process.env.DSH_HOME; const oldStore = process.env.PRW_ROLE_STORE;
  process.env.DSH_HOME = iso; process.env.PRW_ROLE_STORE = path.join(iso, "prw", "role-identities.json");
  try {
    const { apply } = await import("../index.js");
    const listeners = new Map(); const effects = [];
    const ctx = {
      logger: { info() {}, warn() {} },
      on(event, fn) { const l = listeners.get(event) ?? []; l.push(fn); listeners.set(event, l); return () => {}; },
      effect(fn) { effects.push(fn); return () => {}; },
      inject(_deps, _cb) { return () => {}; },
      get() { return undefined; },
    };
    apply(ctx, {});
    assert.equal(listeners.get("agent/error")?.length, 2, "agent/error count unchanged");
    assert.equal(listeners.get("agent/disposed")?.length, 3, "agent/disposed count unchanged");
    assert.equal(listeners.get("agent/created")?.length, 5, "agent/created count unchanged");
    assert.equal(listeners.get("agent/pre-step")?.length, 1, "agent/pre-step count unchanged");
    assert.equal(listeners.get("agent/turn-stopping")?.length, 1, "handoff adds one turn-stopping listener");
    assert.equal(listeners.get("agent/status")?.length, 2, "auto-resume + handoff status listeners");
    // dispose callbacks must be callable
    for (const fn of effects) { try { const maybe = fn(); if (typeof maybe === "function") maybe(); } catch { /* ignore */ } }
  } finally {
    if (oldHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = oldHome;
    if (oldStore === undefined) delete process.env.PRW_ROLE_STORE; else process.env.PRW_ROLE_STORE = oldStore;
  }
});
