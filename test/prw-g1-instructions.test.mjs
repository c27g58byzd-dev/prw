import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(REPO, rel), "utf8");
const skill = read("skills/multiagent-pipeline/SKILL.md");
const yaml = read("cordis.patch.yml");
// DSH_HOME is already the .dsh-style directory (fnOS/Linux migration); fall back to the historical ~/.dsh layout.
const homeDir = process.env.USERPROFILE || process.env.HOME || "";
const agentsFile = process.env.DSH_HOME
  ? path.join(process.env.DSH_HOME, "AGENTS.md")
  : (homeDir ? path.join(homeDir, ".dsh", "AGENTS.md") : "");

test("intake/go gate is written into the actually-loaded PRW persona, skill, roles and global AGENTS", async () => {
  for (const k of ["先与用户讨论澄清", "是否全新项目", "好 / 可以开始了 / 开搞", "不得开圆桌", "不得建 task", "不得派子代理", "建议用户新开会话", "条件式授权", "记录条件 + 完成证据", "不走 PRW、不套此门", "记 `intake` 条目"]) assert.ok(skill.includes(k), `skill has ${k}`);
  assert.ok(yaml.includes("INTAKE/GO GATE (user rule 2026-12-28)"));
  for (const k of ["brand-new project", "explicitly says go", "MUST NOT open roundtable planning", "Conditional authorization", "daily-mode does not use this gate"]) assert.ok(yaml.includes(k), `PRW persona has ${k}`);
  const dailyPart = yaml.split("id: preset-daily-mode")[1] || "";
  assert.ok(!dailyPart.includes("INTAKE/GO GATE"), "daily persona does not get the PRW intake gate");
  const lead = (await import("../lib/prw-roles/lead.mjs")).default.prompt;
  for (const k of ["INTAKE/GO GATE", "brand-new project", "explicitly says go", "decision-log", "daily-mode is excluded"]) assert.ok(lead.includes(k), `lead role has ${k}`);
  for (const role of ["pm", "review", "wh"]) {
    const p = (await import(`../lib/prw-roles/${role}.mjs?g1-test=${Date.now()}`)).default.prompt;
    const needles = role === "wh" ? ["INTAKE/GO GATE", "explicit intake/go", "stop and report to Lead"] : ["INTAKE/GO GATE", "decision-log intake entry", "stop and report to Lead"];
    for (const k of needles) assert.ok(p.includes(k), `${role} role has ${k}`);
  }
  if (agentsFile) {
    const a = fs.readFileSync(agentsFile, "utf8");
    for (const k of ["PRW 启动前 intake / go 确认门", "不得派子代理", "条件式授权", "daily-mode 不走 PRW"]) assert.ok(a.includes(k), `global AGENTS has ${k}`);
  }
});

test("demo-first rule is in skill/AGENTS/persona/lead role; non-UI backend stays exempt; daily flow untouched", async () => {
  for (const k of ["UI 需求 demo-first", "先做可点击 demo", "停下等 user 看和改", "不写插件代码", "非 UI 纯后端不受此限"]) assert.ok(skill.includes(k), `skill has ${k}`);
  assert.ok(yaml.includes("UI DEMO-FIRST (user rule)"));
  const lead = (await import("../lib/prw-roles/lead.mjs")).default.prompt;
  assert.ok(lead.includes("UI DEMO-FIRST"));
  for (const role of ["pm", "review", "wh"]) {
    const p = (await import(`../lib/prw-roles/${role}.mjs?demo-test=${Date.now()}`)).default.prompt;
    assert.ok(p.includes("UI DEMO-FIRST"), `${role} has demo-first`);
  }
  if (agentsFile) {
    const agents = fs.readFileSync(agentsFile, "utf8");
    for (const k of ["UI 需求 demo-first", "停下等用户看和改", "非 UI 纯后端不受此限"]) assert.ok(agents.includes(k), `global AGENTS has ${k}`);
  }
  assert.ok(yaml.includes("id: daily-mode") && yaml.includes("excludedSkills: [official-plugins, personalized-pages, multiagent-pipeline, prw-decision, review]"), "daily preset isolation kept");
});

test("watchdog instructions: plugin owns it, Lead must NOT schedule_create a watchdog; handover only by explicit id; ordinary user schedules untouched", async () => {
  assert.ok(skill.includes("插件唯一管理") || skill.includes("插件托管看门狗"));
  assert.ok(skill.includes("不得为看门狗调用 `schedule_create`/`schedule_edit`") || skill.includes("Lead 不得为看门狗调用"));
  assert.ok(!/^- \*\*任务一启动就放狗\*\*：Lead 第一步用 `schedule_create`/m.test(skill), "old self-created watchdog instruction removed");
  assert.ok(yaml.includes("ordinary user schedules must never be touched") && /never call schedule_create\/schedule_edit/i.test(yaml), "persona covers watchdog ownership");
  const lead = (await import("../lib/prw-roles/lead.mjs")).default.prompt;
  for (const k of ["WATCHDOG", "never call schedule_create/schedule_edit", "explicit schedule id handover", "ordinary user schedules untouched"]) assert.ok(lead.includes(k), `lead role has ${k}`);
  if (agentsFile) {
    const agents = fs.readFileSync(agentsFile, "utf8");
    for (const k of ["插件唯一管理", "Lead 不得为 PRW 看门狗调用 schedule_create/schedule_edit", "旧 Lead 自建看门狗只能由原创建者显式交出", "绝不动普通用户 Schedule"]) assert.ok(agents.includes(k), `global AGENTS has ${k}`);
  }
  assert.ok(skill.includes("不按 title/prompt/target/节奏") || skill.includes("不按标题") || skill.includes("不按标题/提示词/节奏"));
});
