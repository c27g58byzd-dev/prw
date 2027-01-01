// V1 static structure: two parallel user presets (one PRW + one standalone daily-mode), daily skill,
// PRW catalog unchanged, R1 guard wired, R3 client branches, pre-existing index.js followup fix kept.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DAILY_MODE_PRESET_ID, PRW_LEAD_PRESET_ID, DAILY_EXCLUDED_PRW_SKILLS, isDailyModePreset, isPrwLeadPreset } from "../lib/daily-mode.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const TASK_DIR = process.env.PRW_TASK_DIR || path.resolve(REPO, "..", ".dsh", "tasks", "2026-12-27-daily-mode");
const WORK_EVIDENCE = path.join(TASK_DIR, "work", "evidence");
const read = (rel) => fs.readFileSync(path.join(REPO, rel), "utf8");
const readEvidence = (name) => { try { return fs.readFileSync(path.join(WORK_EVIDENCE, name), "utf8"); } catch { return null; } };
const readTask = (rel) => { try { return fs.readFileSync(path.join(TASK_DIR, rel), "utf8"); } catch { return null; } };
const writeEvidence = (name, value) => { fs.mkdirSync(WORK_EVIDENCE, { recursive: true }); fs.writeFileSync(path.join(WORK_EVIDENCE, name), JSON.stringify(value, null, 2)); };

const YAML = read("cordis.patch.yml");
const yamlLines = YAML.split(/\r?\n/);
const presetRows = yamlLines.map((l, i) => ({ l, i, m: /^    - id: (preset-\S+)\s*$/.exec(l) })).filter((x) => x.m);
const hostIdx = yamlLines.findIndex((l) => l.startsWith("# PRW host-half:"));
const prwBlock = yamlLines.slice(presetRows[0].i, presetRows[1]?.i ?? hostIdx).join("\n");
const dailyBlock = yamlLines.slice(presetRows[1]?.i ?? hostIdx, hostIdx).join("\n");

const DAILY_MODULES = [
  "@deepseek-ai/dsh-persona",
  "@deepseek-ai/dsh-agent-instructions",
  "@deepseek-ai/dsh-time-context",
  "@deepseek-ai/dsh-tool-bash",
  "@deepseek-ai/dsh-tool-pwsh",
  "@deepseek-ai/dsh-tool-fs",
  "@deepseek-ai/dsh-tool-fs-search",
  "@deepseek-ai/dsh-tool-jobs",
  "@deepseek-ai/dsh-tool-schedule",
  "@deepseek-ai/dsh-command-goal",
  "@deepseek-ai/dsh-tool-goal",
  "@deepseek-ai/dsh-compaction-basic",
  "@deepseek-ai/dsh-command-compact",
  "@deepseek-ai/dsh-compaction-tool-result-pruner",
  "@deepseek-ai/dsh-tool-ask-user",
  "@deepseek-ai/dsh-tool-todo",
  "@deepseek-ai/dsh-tool-web",
  "@deepseek-ai/dsh-tool-cordis",
  "@deepseek-ai/dsh-skill-filesystem",
  "@deepseek-ai/dsh-tool-skill",
  "@deepseek-ai/dsh-tool-present",
  "@deepseek-ai/dsh-plugin-manager/tools",
  "@deepseek-ai/dsh-plugin-market/tools",
  "@deepseek-ai/dsh-tool-document",
];

test("V1 cordis.patch.yml declares exactly two user presets: PRW prw-lead + standalone daily-mode", () => {
  assert.equal((YAML.match(/name: '@deepseek-ai\/dsh-agent-preset'/g) ?? []).length, 2);
  assert.deepEqual(presetRows.map((x) => x.m[1]), ["preset-prw-lead", "preset-daily-mode"]);
  assert.ok(hostIdx > presetRows[1].i, "host row stays after both preset blocks");
  // PRW block: still the single PRW preset with its role toolkit/control surface; only excludedSkills gains daily-mode.
  for (const needle of [
    "id: prw-lead", 'name: "PRW"', "order: 20", "prw-role-toolkit", "role: preset-toolkit",
    "tool-subagent-control", "name: '@deepseek-ai/dsh-tool-document'",
  ]) assert.ok(prwBlock.includes(needle), `PRW block keeps ${needle}`);
  assert.ok(prwBlock.includes("excludedSkills: [official-plugins, personalized-pages, daily-mode]"));
  assert.equal((prwBlock.match(/excludedSkills:/g) ?? []).length, 1);
  // daily block identity/config.
  assert.ok(dailyBlock.includes("id: daily-mode"));
  assert.ok(dailyBlock.includes('name: "日常模式"'));
  assert.ok(dailyBlock.includes("description:"));
  assert.ok(dailyBlock.includes("order: 30"));
  assert.equal((dailyBlock.match(/name: '@deepseek-ai\/dsh-agent-preset'/g) ?? []).length, 1);
  // daily tool rows exactly the planned generic list; no PRW/role/subagent/plan machinery.
  const dailyModules = [...dailyBlock.matchAll(/^\s+(?:- )?name: '(@deepseek-ai\/[^']+)'/gm)].map((m) => m[1]).filter((n) => n !== "@deepseek-ai/dsh-agent-preset");
  assert.deepEqual([...new Set(dailyModules)].sort(), [...new Set(DAILY_MODULES)].sort());
  assert.equal(dailyModules.length, DAILY_MODULES.length, "no duplicate/extra module rows in daily block");
  const forbidden = /prw-role-toolkit|prw_delegate|tool-subagent-control|preset-toolkit|wait_agent|list_agents|send_message|interrupt_agent|prw-pm|prw-review|prw-wh|dsh-tool-subagent|agent_preset|exit_plan_mode|plan-mode|tool-workflow/;
  // The persona necessarily names the things it forbids ("不调用 prw_delegate"); check machinery outside that text.
  const dailyMachinery = dailyBlock.replace(/prefix: \|-\n[\s\S]*?(?=\n          - id: agent-instructions)/, "prefix: |-\n<daily persona elided>");
  assert.ok(dailyMachinery.includes("<daily persona elided>"), "persona block was located");
  assert.ok(!forbidden.test(dailyMachinery), `daily config must not contain PRW/delegation/plan machinery: ${forbidden}`);
  assert.ok(!dailyBlock.includes("role: preset-toolkit"));
  // daily skill isolation config.
  assert.ok(dailyBlock.includes("excludedSkills: [official-plugins, personalized-pages, multiagent-pipeline, prw-decision, review]"));
  // daily-mode article review: references the local article-review skill, does not exclude it and does not
  // confuse it with the PRW boundary-review skill (review stays excluded as a PRW workflow skill).
  const dailyExcluded = /excludedSkills: \[([^\]]*)\]/.exec(dailyBlock)?.[1]?.split(",").map((s) => s.trim()) ?? [];
  assert.ok(!dailyExcluded.includes("article-review"), "daily-mode must not exclude article-review");
  assert.ok(dailyExcluded.includes("review"), "PRW review skill stays excluded from daily-mode");
  assert.ok(dailyBlock.includes("article-review"), "daily persona references article-review");
  assert.ok(dailyBlock.includes("文章校审"), "daily persona mentions 文章校审");
  assert.ok(dailyBlock.includes("不套 PRW Review"), "daily persona distinguishes article review from PRW Review");
  assert.ok(dailyBlock.includes("不伪造"), "daily persona forbids fabricating review results");
  assert.ok(!prwBlock.includes("article-review"), "PRW block must not be touched by the daily article-review addition");
  // persona markers + safety boundary.
  for (const needle of ["DAILY-MODE PERSONA", "日常模式」（daily-mode）", "最短可行步骤", "实际操作验证", "不启用圆桌", "不调用 prw_delegate", "不可逆操作", "管理员权限/UAC/2FA", "2FA/登录由用户本人完成", "不是插件级强沙箱", "不声称真实模型 100% 遵从"]) {
    assert.ok(dailyBlock.includes(needle), `daily persona contains ${needle}`);
  }
  // PRW diff vs backup: exactly the one excludedSkills line.
  const backupYaml = readTask("evidence/backup-before/cordis.patch.yml");
  assert.ok(backupYaml, "daily-mode backup-before/cordis.patch.yml must be present (the PRW-block diff guard must not be skipped silently)");
  let prwDiff = null;
  if (backupYaml) {
    const bl = backupYaml.split(/\r?\n/);
    const bi = bl.findIndex((l) => /^    - id: preset-prw-lead\s*$/.test(l));
    const bnext = bl.findIndex((l, i) => i > bi && /^    - id: preset-/.test(l));
    const bhost = bl.findIndex((l) => l.startsWith("# PRW host-half:"));
    const trimComments = (lines) => { const x = [...lines]; while (x.length && (x.at(-1).trim() === "" || x.at(-1).trimStart().startsWith("#"))) x.pop(); return x; };
    const oldLines = trimComments(bl.slice(bi, bnext >= 0 ? bnext : bhost));
    const newLines = trimComments(yamlLines.slice(presetRows[0].i, presetRows[1].i));
    const oldBlock = oldLines.join("\n");
    const newBlock = newLines.join("\n");
    // v2: the PRW persona intentionally gains user-required rules (intake/go, watchdog ownership,
    // demo-first, disclaimer). Everything else must stay identical to the daily baseline except excludedSkills.
    // 2026-12-31 authorized 0.6.0 rules line (fresh intake / peak-valley gating / context handoff) is the only new PRW persona line added in 0.6.0.
    const NEW_RULE = /^\s+(BRIEF REPORTING \(user rule 2026-12-28\)|INTAKE\/GO GATE \(user rule 2026-12-28\)|WATCHDOG: the PRW watchdog is owned ONLY|UI DEMO-FIRST \(user rule\)|DISCLAIMER \/ COMPLIANCE: this is a development aid|免责声明\/合规（PRW）|0\.6\.0 RULES \(2026-12-31)/;
    const addedRuleLines = newLines.filter((l) => NEW_RULE.test(l));
    const newWithoutNewRules = newLines.filter((l) => !NEW_RULE.test(l));
    // Normalize the authorized package/repo rename (dsh-prw -> backup name dsh-pjw, new repo -> backup repo) before comparing; everything else must be identical.
    const normalizedNew = newWithoutNewRules.join("\n").split("dsh-prw").join("dsh-pjw").split("c27g58byzd-dev/prw").join("c27g58byzd-dev/dsh-pjw").replace("excludedSkills: [official-plugins, personalized-pages, daily-mode]", "excludedSkills: [official-plugins, personalized-pages]");
    // 2026-12-29 authorized roundtable-seats rule: the fixed-entry sentence in the PRW persona is normalized before the historical diff.
    const normalizeEntry = (s) => s.replace(/Fixed entry: [^\n]*?Lead decides and sends PM to refine\./g, "Fixed entry: <roundtable-entry>.");
    // 2026-12-30 authorized readability fix: only the PRW preset description is localized (exact old/new strings -> same placeholder).
    const PRW_DESC_OLD = '        description: "PRW: the only user-facing PRW mode. Internal roles (PM/Review/WH and future roles) are assembled by the PRW role runtime; children remain DSH-managed local subagents."';
    const PRW_DESC_NEW = '        description: "PRW：唯一面向用户的 PRW 模式；PM/Review/WH 等内部角色由 PRW 角色运行时装配，子代理仍为 DSH 托管的本地子代理。"';
    const normalizeAuthorizedDescription = (s) => s.replace(PRW_DESC_NEW, '        description: "<authorized PRW preset description localization>"').replace(PRW_DESC_OLD, '        description: "<authorized PRW preset description localization>"');
    assert.equal(normalizeAuthorizedDescription(normalizeEntry(normalizedNew)), normalizeAuthorizedDescription(normalizeEntry(oldBlock)), "PRW block differs from backup only by excludedSkills daily-mode, the user-required v2 persona rules, the authorized dsh-pjw->dsh-prw rename, the authorized roundtable-seats fixed-entry rule and the authorized PRW preset description localization");
    assert.ok(addedRuleLines.length >= 4, "v2 user-required rule lines present in PRW persona");
    prwDiff = { comparedWithBackup: true, addedRuleLines: addedRuleLines.map(l => l.trim().slice(0, 70)) };
    assert.equal(prwDiff.comparedWithBackup, true, "PRW-block backup diff was actually compared");
  } else {
    prwDiff = { comparedWithBackup: false, note: "backup not present in this checkout; structural assertions only" };
  }
  writeEvidence("prw-block-diff.json", { at: new Date().toISOString(), prwDiff });
  writeEvidence("v1-static.json", {
    at: new Date().toISOString(), presetRows: presetRows.map((x) => x.m[1]), dailyModules, prwDiff,
    dailyForbiddenMatched: forbidden.exec(dailyMachinery)?.[0] ?? null,
    dailyPersonaMentionsPrwDelegateOnlyAsForbidden: dailyBlock.includes("不调用 prw_delegate"),
  });
});

test("V1 daily-mode SKILL.md exists with frontmatter/guidance; PRW three skills remain; lib constants", async () => {
  const skill = read("skills/daily-mode/SKILL.md");
  const fm = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(skill);
  assert.ok(fm, "frontmatter present");
  assert.match(fm[1], /^name: daily-mode$/m);
  assert.match(fm[1], /^description: ".+"$/m);
  assert.ok(!/disable-model-invocation|user-invocable:\s*false/.test(fm[1]), "daily skill is model- and user-invocable");
  for (const needle of ["查证", "最短可行步骤", "实际验证", "简明报告", "安装/卸载/升级", "安全确认", "不可逆操作", "删除数据", "管理员权限/UAC/2FA", "2FA/登录/验证码由用户本人完成", "付费/额度、对外发送/发布", "不是插件强制的安全沙箱", "不声称真实模型 100% 遵从", "不因日常模式豁免", "不绕权限"]) {
    assert.ok(skill.includes(needle), `SKILL.md contains ${needle}`);
  }
  // daily-mode article review section: local skill reference, v1.2 flow, output name, boundary (advisory,
  // read-only, no PRW artifacts/delegation/Review confusion) and honest no-skill fallback.
  for (const needle of ["article-review", "文章校审", "《文章校审规则 v1.2》", "四层评分", "内容准确性 40", "语言规范 30", "格式引用 20", "AI 专项 10", "草稿预审", "单评自检声明", "article-review-<文章名>-<日期>.md", "建议性预审", "不改写原稿", "不伪造", "不建 PRW 产物", "PRW 的 `review` 是守界审查"]) {
    assert.ok(skill.includes(needle), `SKILL.md contains article-review guidance: ${needle}`);
  }
  assert.ok(!/excludedSkills/.test(skill), "SKILL.md does not carry preset config");
  for (const s of ["multiagent-pipeline", "prw-decision", "review"]) {
    assert.ok(fs.existsSync(path.join(REPO, "skills", s, "SKILL.md")), `PRW skill ${s} still exists`);
  }
  assert.equal(DAILY_MODE_PRESET_ID, "daily-mode");
  assert.equal(PRW_LEAD_PRESET_ID, "prw-lead");
  assert.deepEqual([...DAILY_EXCLUDED_PRW_SKILLS], ["multiagent-pipeline", "prw-decision", "review"]);
  assert.equal(isDailyModePreset("daily-mode"), true);
  assert.equal(isDailyModePreset("prw-lead"), false);
  assert.equal(isPrwLeadPreset("prw-lead"), true);
  assert.equal(isPrwLeadPreset("daily-mode"), false);
});

test("V1 index.js keeps the pre-existing followup id/role fix and wires the R1 guard; client.js keeps PRW body + adds daily branches", () => {
  const idx = read("index.js");
  for (const needle of [
    'import { randomUUID } from "node:crypto";',
    "id: randomUUID(),", 'role: "user",', 'source: { kind: "prw-auto-resume" },', "autoResumePrompt(reason)",
    "isPrwAutoResumeAgent(agent, ctx)) return;", 'import { isTimeoutFailure, createResumeLimiter, autoResumePrompt, isPrwAutoResumeAgent } from "./lib/prw-auto-resume.mjs";',
  ]) assert.ok(idx.includes(needle), `index.js keeps/wires ${needle}`);
  // v2: index.js grew consent-gated routes and background controllers, so the old byte-equality
  // against the daily baseline index.js is replaced by preservation assertions for the exact
  // ops-incident fix + R1 guard (and the new consent/auto-advance gates that protect them).
  const before = readTask("evidence/backup-before/index.js");
  if (before) assert.ok(before.includes('import { randomUUID } from "node:crypto";'), "backup itself is the dirty working-tree version");
  const followupBlock = idx.slice(idx.indexOf("agent.followup({"), idx.indexOf("agent.followup({") + 260);
  for (const needle of ['id: randomUUID(),', 'role: "user",', 'source: { kind: "prw-auto-resume" },']) assert.ok(followupBlock.includes(needle), `auto-resume followup keeps ${needle}`);
  assert.ok(idx.includes("if (isPrwAutoResumeAgent(agent, ctx)) return;") || idx.includes("if (!isPrwAutoResumeAgent(agent, ctx)) return;"), "R1 PRW-only guard preserved");
  assert.ok(idx.includes("if (!isAllowed() || !enabledNow()) return;"), "merged auto-advance + consent re-check before injection");
  assert.ok(idx.includes("consent_required") && idx.includes("acceptConsent") && idx.includes("declineConsent"), "consent gate wired in host");
  const client = read("client.js");
  for (const needle of [
    "function sessionPresetOf(state, sessionId)", "function isDailyModeSessionPreset(preset)", "function PrwProgressBody(props)",
    "return h(PrwProgressBody, props);", "'PRW 进度仅用于 PRW 模式。'", "if (isDailyModeSessionPreset(preset)) return null;",
    "免费 PRW", "自定义 Review 规则（本项目）", "打开项目进度侧边栏", "ctx.sidebarRight.openTab('prw-progress')",
    "id: 'prw:progress'", "kind: 'prw-progress'", "title: () => makeT(UI_LANG.get().lang)('tab.project')",
    "sidebar.right.pane.tab.title", "function PaneTitle()",
  ]) assert.ok(client.includes(needle), `client.js contains ${needle}`);
  // bilingual UI keeps the daily-mode isolation: neutral hint via dictionary key, HeaderButton suppressed only for daily-mode,
  // and the language-aware sidebar chip title comes from a registered title seat (not the open-time title callback).
  assert.ok(client.includes("'daily.only'") && client.includes("data-prw-daily-neutral"), "daily-mode neutral hint is localized through the dict");
  assert.ok(client.includes("ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({ name: 'sidebar.right.pane.tab.title', key: 'prw:progress' }, PaneTitle))"), "live chip title seat registered");
  assert.equal((client.match(/function PrwProgressBody\(/g) ?? []).length, 1);
  assert.ok(client.includes("sessionPresetOf, isDailyModeSessionPreset, ProgressPanel, PrwProgressBody, makeHeaderButton"));
  assert.ok(client.includes("data-prw-consent"), "v2 consent gate markers present");
  assert.ok(client.includes("PREFS_KEY = 'dsh-prw.ui-prefs.v1'"), "only display prefs use localStorage (no evidence data)");
});

test("V1 docs/version/locale expose daily-mode without claiming real-model/GUI verification", () => {
  const pkg = JSON.parse(read("package.json"));
  assert.match(pkg.version, /^0\.\d+\.\d+(?:-preview\.\d+)?$/); // 0.3.0 published; 0.4.0-preview.2 in tree (pending beta publish)
  assert.match(pkg.description, /daily-mode/);
  assert.ok(pkg.files.includes("skills") && pkg.scripts.test === "node --test test/*.test.mjs");
  const readme = read("README.md");
  for (const needle of ["daily-mode", "日常模式", "与 PRW 并列", "安全确认", "未实测", "只服务 `prw-lead`"]) assert.ok(readme.includes(needle), `README contains ${needle}`);
  const changelog = read("CHANGELOG.md");
  assert.match(changelog, /daily-mode/);
  assert.match(changelog, /日常模式/);
  for (const loc of ["zh", "en"]) {
    const data = JSON.parse(read(`locale/${loc}.json`));
    assert.match(data.meta.description, /daily-mode/);
  }
  assert.match(read("docs/ARCHITECTURE.md"), /daily-mode/);
  assert.ok(read("lib/prw-auto-resume.mjs").includes("isPrwAutoResumeAgent"));
});
