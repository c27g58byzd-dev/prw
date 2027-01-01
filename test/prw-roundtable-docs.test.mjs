// Roundtable seats docs/rules assertions (0.6.0 docs/rules sync):
// - 0.6.0 is published to npm latest and beta (2027-01-01) with no GitHub release; 0.5.1 is previous history (2026-12-31);
//   0.5.0 is history; preview.3 is a never-published history snapshot; published preview.2 history untouched;
// - current rules/docs (repo + global) describe 圆桌 / default 6 fixed seats / custom seats / Lead host / snapshot records
//   and carry no old seat names (variants included); history sections keep their original wording.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { validateSeatFields, readRoundtableLog, DEFAULT_SEAT_IDS } from "../lib/prw-roundtable-seats.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(HERE, "..");
const read = (rel) => fs.readFileSync(path.join(REPO, rel), "utf8");
const OLD = /红蓝|蓝方|红方|蓝红|蓝\/红|红\/蓝|蓝、红/;
const noOld = (text, label) => { const m = text.match(OLD); assert.equal(m, null, label + " must not carry old seat wording: " + (m ? m[0] : "")); };

test("version is 0.6.0 (published npm latest/beta 2027-01-01; no GitHub release) with roundtable seats in the release notes; preview.3 is a never-published history snapshot", () => {
  const pkg = JSON.parse(read("package.json"));
  assert.equal(pkg.version, "0.6.0");
  assert.ok(/roundtable planning/.test(pkg.description) || pkg.description.includes("把关流程"), "package metadata uses 圆桌/把关流程");
  assert.ok(!pkg.keywords.includes("red-blue"));
  const preview = read("PREVIEW.md");
  assert.ok(preview.split(/\r?\n/)[0].includes("0.6.0"));
  assert.ok(preview.split(/\r?\n/)[0].includes("已发布 npm latest 与 beta") && preview.split(/\r?\n/)[0].includes("2027-01-01"));
  assert.ok(preview.includes("0.5.1 已发布于 npm latest 与 beta"), "published 0.5.1 status kept");
  assert.ok(preview.includes("0.6.0 已发布于 npm latest 与 beta（2027-01-01）") && preview.includes("未发布 GitHub release"), "0.6.0 is published on npm latest/beta with no GitHub release");
  assert.ok(preview.includes("0.3.0 是旧 latest 历史"));
  assert.ok(!preview.includes("0.6.0 开发中") && !preview.includes("尚未发布 npm") && !preview.includes("npm latest 仍为 0.3.0") && !preview.includes("latest 仍为 0.3.0") && !preview.includes("@beta 才是 0.5.0"));
  const cur = preview.slice(0, preview.indexOf("## 历史：0.4.0-preview.3"));
  for (const k of ["默认 6 固定席", "自定义席", "主持人 Lead", "成本席", "roundtable/seats.json", "roundtable/ROUNDTABLE.json", "roundtable-seats", "未验证", "0.5.1", "无需 `@beta`", "registry.npmmirror.com", "dsh-prw-0.6.0.tgz", "dsh-prw-0.5.1.tgz"]) assert.ok(cur.includes(k), "PREVIEW current roundtable bullet: " + k);
  assert.ok(!cur.includes("0.6.0 开发中") && !cur.includes("0.6.0 尚未发布"), "PREVIEW current no longer says 0.6.0 is in development/unpublished");
  noOld(cur, "PREVIEW current");
  const cl = read("CHANGELOG.md");
  const topHeading = cl.split(/\r?\n/).find((l) => l.startsWith("## "));
  assert.equal(topHeading, "## 0.6.0 — 2026-12-31（已发布 npm latest 与 beta，2027-01-01）");
  const top = cl.slice(0, cl.indexOf("## 0.5.0"));
  const top06 = cl.slice(0, cl.indexOf("## 0.5.1 — 2026-12-31"));
  for (const k of ["0.5.1", "已发布 npm latest 与 beta", "2026-12-31", "0.3.0 是旧 latest 历史", "无需 `@beta`", "0.4.0-preview.2", "大白话简介", "roundtable/seats.json", "roundtable/ROUNDTABLE.json", "roundtable-seats", "成本席最小可实现动作审查", "0.4.0-preview.3 从未发布 npm", "未验证"]) assert.ok(top.includes(k), "CHANGELOG current slice: " + k);
  for (const k of ["0.6.0", "已发布于 npm latest 与 beta（2027-01-01）", "未发布 GitHub release", "121e957", "985f634", "1a812cf", "f9c32dd", "未验证"]) assert.ok(top06.includes(k), "CHANGELOG 0.6.0 slice: " + k);
  assert.ok(!top06.includes("0.6.0 开发中") && !top06.includes("0.6.0 尚未发布"), "CHANGELOG 0.6.0 no longer says unpublished/in development");
  assert.ok(!top.includes("npm latest 仍为 0.3.0") && !top.includes("latest 仍为 0.3.0") && !top.includes("@beta 才是 0.5.0"), "CHANGELOG current no longer keeps latest=0.3.0 / @beta-required wording");
  noOld(top, "CHANGELOG current slice");
  assert.ok(cl.includes("## 0.5.0 — 2026-12-30（历史版本；曾发布 npm latest 与 beta，已被 0.5.1 取代）"), "0.5.0 heading is marked historical");
  assert.ok(cl.includes("## 0.4.0-preview.2 — preview (beta, 2026-12-28)"), "published preview.2 history heading preserved");
  assert.ok(cl.slice(cl.indexOf("## 0.4.0-preview.2")).includes("不启用圆桌/红蓝"), "old preview/daily history wording stays untouched as history");
});

test("current repo rules/docs carry 圆桌 + 6 fixed seats + custom seats + Lead host + snapshot records and no old seat wording", async () => {
  const files = [
    "README.md", "PREVIEW.md", "cordis.patch.yml", "locale/zh.json", "locale/en.json", "package.json", "client.js", "index.js",
    "lib/prw-roundtable-seats.mjs", "lib/prw-intake-gate.mjs",
    "docs/ARCHITECTURE.md", "docs/ARCHITECTURE.html", "docs/ONE-PAGE.md", "docs/ONE-PAGE.html", "docs/SIDEBAR-V2.md",
    "skills/multiagent-pipeline/SKILL.md", "skills/prw-decision/SKILL.md", "skills/review/SKILL.md", "skills/daily-mode/SKILL.md",
  ];
  for (const f of files) noOld(read(f), f);
  const ch = read("CHANGELOG.md");
  noOld(ch.slice(0, ch.indexOf("## 0.5.0")), "CHANGELOG current section");
  // skill: prw-decision (roundtable method)
  const decision = read("skills/prw-decision/SKILL.md");
  for (const k of ["PRW 圆桌", "主持人：Lead", "不替代方案席起草", "不负责挑错", "方案席", "安全", "成本", "用户视角", "质疑席", "任务划分席", "自定义席位", "roundtable/seats.json", "roundtable/ROUNDTABLE.json", "current.seats", "frozenRounds", "participants", "开轮快照", "下一轮", "圆桌不执行", "执行角色不进圆桌默认席位", "自定义提示词从属于", "不新增派发工具或后门", "costQuestionsClosed=true", "minimalEvidenceComplete=true", "proposal | objection | response | revision | note | cost_question | cost_response | minimal_evidence", "循环第 2–5 步", "进第 7 步"]) assert.ok(decision.includes(k), "prw-decision skill: " + k);
  assert.ok(!decision.includes("进第 6 步"), "prw-decision loop must not skip to the loop step");
  assert.ok(!decision.includes("确认无新异议后收口冻结"), "host must confirm the three freeze conditions");
  // skill: multiagent-pipeline
  const skill = read("skills/multiagent-pipeline/SKILL.md");
  for (const k of ["先圆桌规划，后 PRW", "默认 6 固定席", "方案席", "质疑席", "任务划分席", "主持人", "roundtable/seats.json", "roundtable/ROUNDTABLE.json", "current.seats", "快照", "下一轮", "圆桌不执行", "不替代方案席起草", "不负责挑错", "自定义提示词从属于", "成本席最小可实现动作问题全部闭环", "所有保留提议有不可再精简证据"]) assert.ok(skill.includes(k), "multiagent-pipeline skill: " + k);
  assert.ok(!skill.includes("无新成立异议即冻结") && !skill.includes("质疑席无新异议后更新冻结稿"), "multiagent-pipeline carries no old one-condition freeze wording");
  // cordis persona
  const yaml = read("cordis.patch.yml");
  for (const k of ["Fixed entry: roundtable planning FIRST (not PRW)", "MUST NOT open roundtable planning", "方案席/安全/用户视角/质疑席/任务划分席/成本", "roundtable/seats.json", "current.seats", "frozenRounds[].participants", "host is not a seat", "does not draft for the proposal seat or hunt objections", "costQuestionsClosed=true", "minimalEvidenceComplete=true", "cost_question/cost_response/minimal_evidence", "speaks only from its own perspective", "does not trade off other seats' concerns"]) assert.ok(yaml.includes(k), "cordis persona: " + k);
  assert.ok(!yaml.includes("roundtable/red-blue"));
  // role prompts
  const lead = (await import("../lib/prw-roles/lead.mjs")).default.prompt;
  for (const k of ["ROUNDTABLE SEATS (user rule 2026-12-29)", "方案席(proposal)", "质疑席(challenge)", "任务划分席(split)", "roundtable/seats.json", "roundtable/ROUNDTABLE.json", "current.seats", "frozenRounds[].participants", "use ONLY that snapshot for the whole round", "不替代方案席起草", "不负责挑错", "subordinate to the rules", "never executes", "PM/Review/WH are not default seats", "costQuestionsClosed=true", "minimalEvidenceComplete=true", "cost_question/cost_response/minimal_evidence", "speaks only from its own perspective", "does not trade off other seats' concerns"]) assert.ok(lead.includes(k), "lead prompt: " + k);
  assert.ok(!lead.includes("only when the Challenge seat has no new valid objection, and copy"), "lead prompt must not carry old one-condition freeze wording");
  assert.ok(lead.includes("MUST NOT open roundtable planning") && !lead.includes("roundtable/red-blue"));
  for (const [role, p] of [["pm", (await import("../lib/prw-roles/pm.mjs")).default.prompt], ["review", (await import("../lib/prw-roles/review.mjs")).default.prompt], ["wh", (await import("../lib/prw-roles/wh.mjs")).default.prompt]]) {
    assert.ok(p.includes("exec roles (PM/Review/WH) never occupy default roundtable seats"), role + " prompt states exec roles are not roundtable seats");
    assert.ok(!p.includes("roundtable/red-blue"));
    noOld(p, role + " prompt");
  }
  // README roundtable section
  const readme = read("README.md");
  for (const k of ["## 圆桌席位（0.5.0 起已发布；0.6.0 沿用）", "默认 6 固定席", "主持人由 Lead 兼任并显示", "自定义席位", "roundtable/seats.json", "roundtable/ROUNDTABLE.json", "开轮快照", "/api/prw-progress/roundtable-seats", "roundtable_seat_fixed", "roundtable_seats_corrupt", "含自定义席的真实 Lead 圆桌执行（真实模型会话）未端到端验证", "成本席问题全部闭环", "所有保留提议有不可再精简证据"]) assert.ok(readme.includes(k), "README: " + k);
  assert.ok(!readme.includes("质疑席无新异议冻结"), "README quickstart carries the three-condition freeze");
  // docs md + html
  for (const f of ["docs/ARCHITECTURE.md", "docs/ARCHITECTURE.html", "docs/ONE-PAGE.md", "docs/ONE-PAGE.html"]) {
    const s = read(f);
    for (const k of ["圆桌", "方案席", "质疑席"]) assert.ok(s.includes(k), f + ": " + k);
    assert.ok(s.includes("0.4.0-preview.3"), f + " keeps preview.3 history line");
    assert.ok(s.includes("0.6.0") && s.includes("已发布 npm latest 与 beta") && s.includes("未发布 GitHub release") && s.includes("0.5.1"), f + " carries the 0.6.0-published / 0.5.1-history status");
  }
  const sidebar = read("docs/SIDEBAR-V2.md");
  assert.ok(sidebar.includes("## v2.4 预览版契约（0.4.0-preview.3，待发布 beta；圆桌席位）"));
  const v24 = sidebar.slice(sidebar.indexOf("## v2.4"));
  for (const k of ["data-rt-card", "data-rt-check", "data-rt-remove", "data-rt-summary", "data-rt-form-msg", "data-rt-current-seats", "data-rt-frozen", "data-rt-order", "data-rt-freeze-gate", "/api/prw-progress/roundtable-seats", "roundtable_seats_scope_unavailable", "roundtable_seat_action_invalid", "roundtable_seat_fixed", "roundtable_seat_name_taken", "roundtable_seats_limit", "roundtable_seats_corrupt", "roundtable_seats_task_unavailable", "route()", "临时文件+rename"]) assert.ok(v24.includes(k), "SIDEBAR-V2 v2.4: " + k);
  for (const k of ["开轮快照", "下一轮生效", "与 demo rev.4 的 deviation", "不替代方案席起草", "没有记录时不编造", "真实桌面 GUI 重载、含自定义席的真实 Lead 圆桌执行（真实模型会话）未端到端验证"]) assert.ok(v24.includes(k), "SIDEBAR-V2 v2.4: " + k);
  // locale + package metadata
  assert.ok(read("locale/zh.json").includes("把关流程") && read("locale/en.json").includes("review-and-progress"), "locale metadata carries the new plain-language description");
  // history sections keep original wording
  assert.ok(sidebar.includes("## v2.2 预览版契约（0.4.0-preview.2，已发布 beta 历史）"));
});

test("templates: roundtable seats/log examples parse with the real readers (defaults present, no missing defaults, no old names)", () => {
  const seats = JSON.parse(read("templates/roundtable-seats.example.json"));
  assert.equal(seats.schemaVersion, 1); assert.equal(seats.custom.length, 1);
  assert.match(seats.custom[0].id, /^custom-[0-9a-f]{8}$/);
  assert.equal(validateSeatFields({ name: seats.custom[0].name, angle: seats.custom[0].angle, prompt: seats.custom[0].prompt }).ok, true);
  assert.equal(validateSeatFields({ name: seats.custom[0].name, angle: seats.custom[0].angle, prompt: seats.custom[0].prompt }).value.name, "法务");
  assert.equal(seats.custom[0].enabled, true);
  const log = JSON.parse(read("templates/roundtable-log.example.json"));
  assert.equal(log.schemaVersion, 1);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "prw-rt-docs-"));
  fs.mkdirSync(path.join(dir, "roundtable"), { recursive: true });
  fs.writeFileSync(path.join(dir, "roundtable", "ROUNDTABLE.json"), JSON.stringify(log), "utf8");
  const parsed = readRoundtableLog(dir);
  assert.equal(parsed.status, "ok");
  assert.deepEqual(parsed.missingDefaultSeats, []);
  for (const id of DEFAULT_SEAT_IDS) assert.ok(parsed.current.seats.includes(id), "example snapshot includes default " + id);
  assert.equal(parsed.current.records.length, 6);
  assert.ok(parsed.current.records.every((r) => parsed.current.seats.includes(r.seatId)));
  assert.equal(parsed.frozenRounds.length, 1);
  assert.equal(parsed.frozenRounds[0].noNewObjections, true);
  assert.equal(parsed.frozenRounds[0].costQuestionsClosed, true, "template frozen sample keeps costQuestionsClosed");
  assert.equal(parsed.frozenRounds[0].minimalEvidenceComplete, true, "template frozen sample keeps minimalEvidenceComplete");
  assert.deepEqual(parsed.frozenRounds[0].participants, [...DEFAULT_SEAT_IDS]);
  noOld(read("templates/roundtable-seats.example.json") + read("templates/roundtable-log.example.json"), "templates");
});

test("global rules (if present on this machine): loaded AGENTS.md + main SKILL.md files are synced to 圆桌 with no old wording/variants; nested legacy copies and .bak files are explicitly excluded from the scan", () => {
  const home = process.env.USERPROFILE || process.env.HOME || os.homedir();
  const agentsFile = path.join(home, ".dsh", "AGENTS.md");
  if (fs.existsSync(agentsFile)) {
    const a = fs.readFileSync(agentsFile, "utf8");
    noOld(a, "global AGENTS.md");
    for (const k of ["固定入口：先圆桌", "默认 6 固定席", "主持人", "roundtable/seats.json", "roundtable/ROUNDTABLE.json", "current.seats", "快照", "圆桌不执行", "不替代方案席起草", "不负责挑错", "0.4.0-preview.3", "未发布 npm", "已发布 0.4.0-preview.2 仍为旧行为", "不产生活动 plan", "静默转收费", "所有保留提议最小性证据齐全时可很快放行"]) assert.ok(a.includes(k), "global AGENTS.md: " + k);
  }
  const main = [
    { rel: "multiagent-pipeline/SKILL.md", needles: ["先圆桌规划", "默认 6 固定席", "roundtable/seats.json", "roundtable/ROUNDTABLE.json", "current.seats", "快照", "0.4.0-preview.3", "未发布 npm", "静默转收费", "成本席最小可实现动作问题全部闭环", "所有保留提议有不可再精简证据"] },
    { rel: "prw-decision/SKILL.md", needles: ["PRW 圆桌", "主持人：Lead", "不替代方案席起草", "不负责挑错", "roundtable/seats.json", "current.seats", "frozenRounds", "圆桌不执行", "下一轮", "costQuestionsClosed=true", "minimalEvidenceComplete=true", "循环第 2–5 步", "进第 7 步"] },
    { rel: "review/SKILL.md", needles: ["回圆桌补一轮"] },
  ];
  for (const m of main) {
    const file = path.join(home, ".dsh", "skills", m.rel);
    if (!fs.existsSync(file)) continue;
    const s = fs.readFileSync(file, "utf8");
    noOld(s, "global " + m.rel);
    for (const k of m.needles) assert.ok(s.includes(k), "global " + m.rel + ": " + k);
  }
  // Explicit exclusion list (documented legacy, not loaded): nested outdated copies + *.bak-* backups are NOT scanned here;
  // only the primary skill files above (the ones the skill catalog loads) are current-rule assertions.
});

test("demo baseline is untouched (rev.3 hash) when the task directory is present", () => {
  const demo = path.resolve(REPO, "..", ".dsh", "tasks", "2026-12-29-roundtable-seats", "design", "sidebar-demo.html");
  if (!fs.existsSync(demo)) return;
  const hash = createHash("sha256").update(fs.readFileSync(demo)).digest("hex").toUpperCase();
  assert.equal(hash, "321E5F69F54ED1A06C123EFE148308A97E59D34BB753B53FDB0253DA41249881", "design/sidebar-demo.html rev.3 hash must remain unchanged");
});
