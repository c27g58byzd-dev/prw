// 0.6.0 docs/rules assertions (2026-12-31): version + bin mappings, short locale blurbs unchanged,
// committed backend facts documented without claiming unpublished UI/real E2E, rule text synced across
// the repo skill, the Lead role prompt, the PRW persona and the docs.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(HERE, "..");
const read = (rel) => fs.readFileSync(path.join(REPO, rel), "utf8");
const sha256 = (rel) => createHash("sha256").update(fs.readFileSync(path.join(REPO, rel))).digest("hex");
const count = (text, needle) => text.split(needle).length - 1;

test("0.6.0 version + bin mappings point to the existing committed CLIs; locale short blurbs unchanged from 0.5.1", () => {
  const pkg = JSON.parse(read("package.json"));
  assert.equal(pkg.version, "0.6.0");
  const bins = {
    "prw-preflight": "bin/prw-preflight.mjs",
    "prw-progress": "bin/prw-progress.mjs",
    "prw-free-models": "bin/prw-free-models.mjs",
    "prw-free-probe": "bin/prw-free-probe.mjs",
    "prw-session-fresh": "bin/prw-session-fresh.mjs",
    "prw-peak": "bin/prw-peak.mjs",
    "prw-context-handoff": "bin/prw-context-handoff.mjs",
  };
  for (const [name, target] of Object.entries(bins)) {
    assert.equal(pkg.bin[name], target, "bin " + name);
    assert.ok(fs.existsSync(path.join(REPO, target)), "bin target exists: " + target);
  }
  assert.equal(pkg.scripts.test, "node --test test/*.test.mjs");
  assert.ok(pkg.files.includes("bin") && pkg.files.includes("lib") && pkg.files.includes("test") && pkg.files.includes("skills") && pkg.files.includes("docs"));
  assert.equal(fs.existsSync(path.join(REPO, "package-lock.json")), false, "no package-lock in repo (nothing to sync)");
  // locale short blurbs are byte-identical to the 0.5.1 final wording (no version numbers / no 术语墙)
  assert.equal(sha256("locale/zh.json"), "3161efe9d97ba628a1ba7dc9b3695d2d7d79707219ac7c92700833a7394f0408", "locale/zh.json unchanged");
  assert.equal(sha256("locale/en.json"), "6f947492e0b76db69ec12b9b7962d6dfe671a74af14b092f5aee040f27911de0", "locale/en.json unchanged");
  const zh = JSON.parse(read("locale/zh.json")).meta;
  const en = JSON.parse(read("locale/en.json")).meta;
  assert.ok(zh.title.includes("项目推进自动化插件") && !/0\.\d/.test(zh.title));
  assert.ok(en.title.includes("Project workflow plugin") && !/0\.\d/.test(en.title));
  assert.ok(zh.description.includes("日常模式") && en.description.includes("daily-mode"));
  assert.ok(!zh.description.includes("0.6.0") && !en.description.includes("0.6.0"));
});

test("README / PREVIEW / CHANGELOG: 0.6.0 is published to npm latest and beta (2027-01-01) with no GitHub release; committed backend facts recorded; UI not done and real E2E not verified are explicit; 0.6.0 tgz/shasum only via npm view (no hardcoded hash)", () => {
  const readme = read("README.md"), preview = read("PREVIEW.md"), changelog = read("CHANGELOG.md");
  for (const [label, text] of [["README", readme], ["PREVIEW", preview], ["CHANGELOG", changelog]]) {
    assert.ok(text.includes("0.6.0"), label + " names 0.6.0");
    assert.ok(text.includes("已发布 npm latest 与 beta") && text.includes("2027-01-01"), label + " says 0.6.0 is published on npm latest/beta (2027-01-01)");
    assert.ok(text.includes("未发布 GitHub release"), label + " says 0.6.0 has no GitHub release");
    assert.ok(text.includes("GitHub release"), label + " mentions GitHub release status");
    assert.ok(!text.includes("0.6.0 开发中") && !text.includes("0.6.0 尚未发布") && !text.includes("0.6.0 仍未发布"), label + " no longer says 0.6.0 is in development/unpublished");
    assert.ok(!text.includes("尚未发布 npm") && !text.includes("没有 0.6.0 的 tgz/shasum"), label + " no longer says 0.6.0 has no installable package");
    assert.ok(!(label !== "CHANGELOG" && /\b[0-9a-f]{40}\b/.test(text)), label + " does not hardcode a tarball shasum");
  }
  const r06 = readme.slice(readme.indexOf("## 0.6.0 更新摘要"), readme.indexOf("## 0.5.1 历史摘要"));
  for (const k of ["121e957", "985f634", "1a812cf", "f9c32dd", "envCache", "getProviderEnv", "allowedModels", "command-code", "退出码 0=fresh", "≤9", "≥10", "unknown", "09:00–12:00", "14:00–18:00", "auto` 默认 false", "peak_hours_corrupt", "30 分钟节流", "暂停到谷值（默认）", "继续本次", "本时段继续", "continue_once", "continue_window", "3 次/10 分钟", "不打断运行中回合", "不阻断手动消息", "peak_not_in_window", "context-handoff.json", "enabled:true", "thresholdTokens:1000000", "64000", "2000000", "effectiveThreshold", "pressureTokens", "5/10 分钟退避", "3 次停手", "HANDOFF.md", "HANDOFF.json", "handoff-archive", "sha256", "fail-closed", "80 字节", "a…z", "handoff_title_exhausted", "prw-handoff", "1500", "handoff_agent_busy", "handoff_already_migrated", "handoff_followup_failed", "不会自动切换界面"]) assert.ok(r06.includes(k), "README 0.6.0 summary: " + k);
  for (const k of ["侧栏 UI 精简", "4 页签", "留言板移除", "联系方式进设置", "自动错峰", "峰值询问提示条", "搬家设置控件", "自动切换前端会话", "真实 DSH 桌面端到端搬家", "真实 provider 网络检测", "未验证"]) assert.ok(r06.includes(k), "README 0.6.0 not-done/unverified list: " + k);
  const p06 = preview.slice(0, preview.indexOf("## 历史："));
  for (const k of ["侧栏 UI 精简", "4 页签", "留言板移除", "联系方式进设置", "自动错峰", "峰值询问提示条", "搬家设置控件", "自动切换前端会话", "真实 DSH 桌面端到端搬家", "真实 provider 网络检测", "未验证"]) assert.ok(p06.includes(k), "PREVIEW 0.6.0 not-done/unverified list: " + k);
  const c06 = changelog.slice(0, changelog.indexOf("## 0.5.1 — 2026-12-31"));
  for (const k of ["侧栏 UI 精简", "4 页签", "留言板移除", "联系方式进设置", "自动错峰", "峰值询问提示条", "搬家设置控件", "自动切换前端会话", "真实 DSH 桌面端到端搬家", "真实 provider 网络检测", "未验证"]) assert.ok(c06.includes(k), "CHANGELOG 0.6.0 not-done/unverified list: " + k);
  // historical 0.5.1/0.5.0 entries stay untouched in content
  assert.ok(changelog.includes("## 0.5.1 — 2026-12-31（已发布 npm latest 与 beta）"));
  assert.ok(changelog.includes("## 0.5.0 — 2026-12-30（历史版本；曾发布 npm latest 与 beta，已被 0.5.1 取代）"));
  assert.ok(changelog.includes("付费兜底（可能收费）") && changelog.includes("0.4.0-preview.3 — 历史预览快照（未发布 npm；已并入 0.5.0）"));
  assert.ok(readme.includes("## 免责声明与使用条款（草案）") && readme.includes("## 许可证") && readme.includes("## 安装与开始"));
  assert.ok(preview.includes("## 合规口径") && preview.includes("MITNC-1.1"));
});

test("docs carry a 0.6.0 current-status block (modules/API/CLI/UI-not-done) and keep old sections marked as history", () => {
  const arch = read("docs/ARCHITECTURE.md");
  assert.ok(arch.includes("## 0.6.0 当前状态（2027-01-01；已发布 npm latest 与 beta，未发布 GitHub release，UI 已实现双语与精简）"));
  assert.ok(arch.includes("下方 §1–§7 为 2026-12-27 的架构初稿") && arch.includes("不代表 0.6.0 现状"));
  for (const k of ["f9c32dd", "121e957", "985f634", "1a812cf", "lib/prw-session-fresh.mjs", "lib/prw-peak-hours.mjs", "lib/prw-auto-advance.mjs", "lib/prw-context-handoff.mjs", "lib/prw-intake-gate.mjs", "bin/prw-session-fresh.mjs", "bin/prw-peak.mjs", "bin/prw-context-handoff.mjs", "GET /api/prw-progress/peak", "POST /api/prw-progress/peak", "GET /api/prw-progress/handoff", "POST /api/prw-progress/handoff", "peak_hours_corrupt", "peak_not_in_window", "handoff_agent_busy", "handoff_already_migrated", "handoff_title_exhausted", "handoff_followup_failed", "UI 未做", "真实 DSH 桌面端到端搬家", "uiWorkspace.openSession", "progress-table", "execution-plan"]) assert.ok(arch.includes(k), "ARCHITECTURE.md 0.6.0: " + k);
  const onepage = read("docs/ONE-PAGE.md");
  assert.ok(onepage.includes("## 2027-01-01 0.6.0 当前状态（已发布 npm latest 与 beta，未发布 GitHub release，UI 已实现双语与精简）"));
  assert.ok(onepage.includes("## 2026-12-27 单入口更新（历史口径；0.6.0 现状见上）"));
  for (const k of ["不建 schedule", "暂停到谷值（默认）", "继续本次", "本时段继续", "未做 UI", "真实 DSH 桌面端到端搬家", "不自动切前端界面"]) assert.ok(onepage.includes(k), "ONE-PAGE.md 0.6.0: " + k);
  const sidebar = read("docs/SIDEBAR-V2.md");
  assert.ok(sidebar.includes("## 0.6.0 现状（2027-01-01；已发布 npm latest 与 beta，未发布 GitHub release，UI 已实现双语与精简）"));
  assert.ok(sidebar.includes("4 页签（项目进度/圆桌/证据池/设置）") && sidebar.includes("Phase 2（仍未做）"));
  for (const k of ["GET /api/prw-progress/peak", "POST /api/prw-progress/peak", "GET /api/prw-progress/handoff", "POST /api/prw-progress/handoff", "自动错峰", "峰值询问提示条", "搬家设置控件", "自动切换前端会话", "真实 DSH 桌面端到端搬家"]) assert.ok(sidebar.includes(k), "SIDEBAR-V2.md 0.6.0: " + k);
  for (const f of ["docs/ARCHITECTURE.html", "docs/ONE-PAGE.html"]) {
    const s = read(f);
    assert.ok(s.includes("0.6.0 现状（2027-01-01，已发布 npm latest 与 beta，未发布 GitHub release") && s.includes("未做 UI") && s.includes("真实桌面端到端未验证"), f + " visible 0.6.0 status note");
    assert.ok(!s.includes("0.6.0 开发中") && !s.includes("尚未发布 npm"), f + " no longer says 0.6.0 is in development/unpublished");
  }
  // HTML editability scripts remain intact
  for (const f of ["docs/ARCHITECTURE.html", "docs/ONE-PAGE.html"]) {
    const s = read(f);
    assert.ok(s.includes("toggleEdit") && s.includes("saveHtml") && s.includes('id="editBtn"') && s.includes('id="board"'), f + " keeps editable-mode wiring");
  }
});

test("multiagent-pipeline skill §15 + pointers: intake freshness, peak/valley ask/auto, context handoff rules; all four P2 status places updated; prw-decision gets only a minimal cross-reference", () => {
  const skill = read("skills/multiagent-pipeline/SKILL.md");
  assert.equal(count(skill, "已并入 0.5.0 发布"), 4, "all four P2 status places updated consistently");
  assert.ok(!skill.includes("当前状态（未发布 npm）") && !skill.includes("0.4.0-preview.3，未发布 npm"), "no stale preview.3-unpublished current status");
  assert.ok(skill.includes("## 15. 0.6.0 规则（intake 新鲜度 / 峰值谷值错峰 / 上下文达阈值自动搬家）"));
  for (const k of ["§15.1", "§15.2", "§15.3", "node bin/prw-session-fresh.mjs <sessionId>", "$DSH_SESSION_ID", "0=fresh", "1=not-fresh", "2=usage", "3=unknown", "4=invalid", "≤9", "≥10", "不得建议用户新开会话", "not-fresh", "unknown", "不循环建议新开", "go 门与 §10 的 1–7 条规则不变", "node bin/prw-peak.mjs status", "09:00–12:00", "14:00–18:00", "周末全天谷值", "auto` 默认 false", "peak_hours_corrupt", "ask_user_question", "暂停到谷值（默认）", "继续本次", "本时段继续", "continue_once", "continue_window", "pause", "auto=true", "auto=false", "30 分钟节流", "手动消息与运行中回合不受峰值门控限制", "schedule_create", "schedule_edit", "一次性谷值定时器", "2000000", "64000", "thresholdTokens:1000000", "enabled:true", "effectiveThreshold = min(thresholdTokens, contextWindow)", "pressureTokens >= effectiveThreshold", "agent/turn-stopping", "agent/status idle", "每个 root 只成功搬一次", "5/10 分钟退避", "3 次停手", "handoff-archive/HANDOFF-<YYYYMMDD-HHmmss>", "sha256", "fail-closed", "不读值", "prw-handoff", "1500", "YYYYMMDD", "a…z", "handoff_title_exhausted", "80 字节", "handoff_agent_busy", "handoff_already_migrated", "handoff_followup_failed", "不会自动切换界面", "手动切到新会话", "不重开已冻结的圆桌", "prw-context-handoff.mjs status|settings|migrate", "/api/prw-progress/handoff", "/api/prw-progress/peak", "真实 DSH 桌面端到端搬家"]) assert.ok(skill.includes(k), "SKILL §15: " + k);
  // pointers in the existing sections
  assert.ok(skill.includes("见 §15.3") && skill.includes("§15.1") && skill.includes("§15.2"), "existing sections point to §15");
  const decision = read("skills/prw-decision/SKILL.md");
  assert.ok(decision.includes("0.6.0 备注") && decision.includes("multiagent-pipeline` §15") && decision.includes("不重开已冻结的圆桌"));
  // decision method body unchanged in structure
  for (const k of ["默认 6 固定席 + 自定义席", "costQuestionsClosed=true", "minimalEvidenceComplete=true", "圆桌不执行"]) assert.ok(decision.includes(k), "prw-decision keeps: " + k);
});

test("Lead prompt and cordis PRW persona carry the 0.6.0 rules and keep their existing structure; daily persona unaffected", async () => {
  const lead = (await import("../lib/prw-roles/lead.mjs")).default.prompt;
  assert.ok(lead.startsWith("## PRW ROLE: lead (root supervisor)"));
  for (const k of ["ROUNDTABLE SEATS (user rule 2026-12-29)", "INTAKE/GO GATE (user rule 2026-12-28)", "WATCHDOG", "UI DEMO-FIRST", "DISCLAIMER", "BRIEF REPORTING (user rule 2026-12-28)", "0.6.0 RULES (2026-12-31"]) assert.ok(lead.includes(k), "lead prompt section: " + k);
  for (const k of ["INTAKE FRESHNESS", "node bin/prw-session-fresh.mjs <sessionId>", "exit 0 fresh", "1 not-fresh", "3 unknown", "MUST NOT suggest opening a new session", "not-fresh", "unknown", "PEAK HOURS", "node bin/prw-peak.mjs status", "ask_user_question", "暂停到谷值（默认）", "继续本次", "本时段继续", "auto=true", "auto=false", "never silently continue", "Manual messages and running turns are never blocked", "schedule_create", "schedule_edit", "NOT implemented", "CONTEXT HANDOFF", "enabled:true, thresholdTokens:1000000", "64000-2000000", "agent/turn-stopping", "agent/status idle", "at most once", "5/10 min", "HANDOFF.md", "HANDOFF.json", "YYYYMMDD", "a..z", "handoff_title_exhausted", "handoff_followup_failed", "prw-handoff", "<1500 chars", "不会自动切换界面", "NOT switch automatically", "NOT reopen the frozen roundtable", "uiWorkspace.openSession", "NOT verified", "current npm latest/beta is 0.5.1"]) assert.ok(lead.includes(k), "lead 0.6.0 rules: " + k);
  const yaml = read("cordis.patch.yml");
  const [prwPart, dailyPart] = yaml.split("id: preset-daily-mode");
  assert.ok(prwPart.includes("0.6.0 RULES (2026-12-31") && !dailyPart.includes("0.6.0 RULES"), "0.6.0 rules only in the PRW persona");
  for (const k of ["INTAKE FRESHNESS", "prw-session-fresh", "PEAK HOURS", "ask_user_question", "暂停到谷值（默认）", "继续本次", "本时段继续", "auto=true", "auto=false", "schedule_create", "schedule_edit", "CONTEXT HANDOFF", "thresholdTokens=1000000", "HANDOFF.md", "HANDOFF.json", "YYYYMMDD", "handoff_title_exhausted", "不会自动切换界面", "NOT verified"]) assert.ok(prwPart.includes(k), "PRW persona 0.6.0: " + k);
  // daily persona still carries its own identity and no PRW workflow rules
  assert.ok(dailyPart.includes("DAILY-MODE PERSONA") && dailyPart.includes("daily-mode 不走 PRW intake/go 门"));
  assert.ok(!dailyPart.includes("INTAKE FRESHNESS") && !dailyPart.includes("ask_user_question"), "daily persona does not receive the PRW 0.6.0 workflow rules");
  // role file keeps its structural fields
  const leadRole = (await import("../lib/prw-roles/lead.mjs")).default;
  assert.deepEqual(leadRole.allowedChildRoles, ["pm"]);
  assert.equal(leadRole.modelPolicy.mode, "inherit");
  assert.ok(Array.isArray(leadRole.toolWhitelist) && leadRole.toolWhitelist.includes("prw_delegate"));
});

test("bilingual source-of-truth: internal tables are English canonical and Chinese is produced by the translation layer; status.json stage is written in canonical English (user directive 2026-12-31 23:58; supersedes the earlier write-Chinese rule)", async () => {
  const stages = ["Roundtable planning", "Plan review", "Implementation", "Self-test", "Artifact review", "WH verification", "Lead acceptance", "Completed", "Paused", "Blocked", "Failed", "Unknown"];
  const legacy = ["lead-acceptance", "artifact-review", "plan-review", "implementing"];
  const skill = read("skills/multiagent-pipeline/SKILL.md");
  assert.ok(skill.includes("\`status.json\` 与双语架构（用户 2026-12-31 23:58 更新") && skill.includes("新写入以英文规范值为准"), "SKILL status.json canonical-English rule present");
  for (const k of [...stages, ...legacy, "title", "current", "next", "转译层"]) assert.ok(skill.includes(k), "SKILL status.json rule: " + k);
  const ruleStart = skill.indexOf("\`status.json\` 与双语架构（用户 2026-12-31 23:58 更新");
  const ruleEnd = skill.indexOf("### 搬家文档");
  assert.ok(ruleStart > 0 && ruleEnd > ruleStart, "SKILL status.json rule located before 搬家文档");
  assert.ok(/\`\`\`json[\s\S]*?"stage": "Artifact review"[\s\S]*?\`\`\`/.test(skill.slice(ruleStart, ruleEnd)), "SKILL carries a canonical-English status.json example");
  const lead = (await import("../lib/prw-roles/lead.mjs")).default.prompt;
  assert.ok(lead.includes("STATUS.JSON / BILINGUAL SOURCE-OF-TRUTH (user directive 2026-12-31 23:58") && lead.includes("internal tables and built-in data are English canonical") && lead.includes("Chinese UI is produced only by the translation layer") && lead.includes("NEW writes use canonical English"), "Lead prompt carries the canonical-English / translation-layer rule");
  for (const k of [...stages, ...legacy]) assert.ok(lead.includes(k), "lead prompt status.json rule: " + k);
  assert.ok(!lead.includes("all NEW writes MUST be Chinese"), "lead prompt no longer requires Chinese writes");
  const yaml = read("cordis.patch.yml");
  const [prwPart, dailyPart] = yaml.split("id: preset-daily-mode");
  assert.ok(prwPart.includes("STATUS.JSON / BILINGUAL SOURCE-OF-TRUTH (user directive 2026-12-31 23:58") && prwPart.includes("NEW writes use canonical English") && !dailyPart.includes("STATUS.JSON / BILINGUAL SOURCE-OF-TRUTH"), "PRW persona carries the canonical-English rule; daily does not");
  const tpl = JSON.parse(read("templates/status.example.json"));
  assert.equal(tpl.stage, "Implementation");
  assert.match(tpl.stage, /^[A-Za-z]+(?: [A-Za-z]+)*$/, "template stage is an English canonical status value");
  assert.match(tpl.title, /[\u4e00-\u9fff]/); assert.match(tpl.current, /[\u4e00-\u9fff]/); assert.match(tpl.next, /[\u4e00-\u9fff]/);
  const readme = read("README.md"), arch = read("docs/ARCHITECTURE.md"), one = read("docs/ONE-PAGE.md"), sidebar = read("docs/SIDEBAR-V2.md"), preview = read("PREVIEW.md"), cl = read("CHANGELOG.md");
  for (const [label, text] of [["README", readme], ["ARCHITECTURE", arch], ["ONE-PAGE", one], ["SIDEBAR-V2", sidebar], ["PREVIEW", preview], ["CHANGELOG", cl]]) {
    assert.ok(text.includes("原始内表") && text.includes("英文 canonical") && text.includes("英文规范值") && text.includes("转译层"), label + " documents the English-canonical + translation-layer rule");
  }
  assert.ok(arch.includes("STATUS.JSON / BILINGUAL SOURCE-OF-TRUTH"));
  assert.ok(one.includes("原始内表英文 canonical") && readme.includes("原始内表"));
  const prog = read("lib/prw-progress.mjs");
  assert.ok(prog.includes("validateStatus") && !prog.includes("STATUS.JSON / BILINGUAL SOURCE-OF-TRUTH"), "lib/prw-progress.mjs validation logic untouched");
});
