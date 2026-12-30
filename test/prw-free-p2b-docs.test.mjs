// 0.5.0 release/docs assertions: 0.5.0 was published to npm beta on 2026-12-30 (npm latest stays 0.3.0; docs correction
// after release is GitHub-only, no npm republish); 0.4.0-preview.3 is a never-published history snapshot merged into
// 0.5.0; the old beta 0.4.0-preview.2 stays historical old behavior.
// Tests 5-7 (docs/*, skills/lib/cordis, global rules) are intentionally kept: those files are not modified by the
// minimal 0.5.0 docs sync and still carry the historical 0.4.0-preview.3 wording.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(HERE, "..");
const read = (rel) => fs.readFileSync(path.join(REPO, rel), "utf8");
const OLD_CURRENT = ["生产 UI 待", "待用户看 demo", "待 demo 确认", "UI unchanged pending user demo", "仍未包含（P2-B）", "在本预览版未启用", "NOT shipped in 0.4.0-preview", "Unreleased — P2"];
const noOld = (text, label) => { for (const k of OLD_CURRENT) assert.ok(!text.includes(k), `${label} must not keep old current-status wording: ${k}`); };

test("package version is 0.5.0; 0.5.0 is published to npm beta (2026-12-30) while npm latest stays 0.3.0", () => {
  const pkg = JSON.parse(read("package.json"));
  assert.equal(pkg.version, "0.5.0");
  assert.equal(pkg.name, "dsh-prw");
  assert.ok(pkg.files.includes("client.js") && pkg.files.includes("docs") && pkg.files.includes("lib") && pkg.files.includes("skills"));
  const preview = read("PREVIEW.md");
  const current = preview.slice(0, preview.indexOf("## 历史：0.4.0-preview.3"));
  assert.ok(preview.split(/\r?\n/)[0].includes("0.5.0"));
  assert.ok(preview.includes("已发布于 npm beta"), "0.5.0 is described as published to npm beta");
  assert.ok(preview.includes("npm latest 仍为 0.3.0"), "npm latest stays 0.3.0");
  assert.ok(!preview.includes("npm 最新已发布 0.5.0") && !preview.includes("npm latest 0.5.0") && !preview.includes("latest 为 0.5.0"), "npm latest is not claimed to be 0.5.0");
  assert.ok(preview.includes("0.4.0-preview.3 从未发布 npm"), "preview.3 is described as never published (history)");
  assert.ok(!current.includes("尚未发布") && !current.includes("待发布"), "0.5.0 current section must not keep unpublished/pending wording");
});

test("README current version note points to 0.5.0 published on npm beta (npm latest 0.3.0; old beta preview.2 is history); preview.3 P2/sidebar lines remain as history", () => {
  const readme = read("README.md");
  const lines = readme.split(/\r?\n/);
  const top = lines.find(l => l.startsWith("> **版本区分**"));
  assert.ok(top, "README version note present");
  for (const k of ["0.5.0", "已发布于 npm beta", "0.3.0", "旧 beta 0.4.0-preview.2", "已发布 0.4.0-preview.2 仍为旧行为", "beta", "P2 免费 PRW", "生产 client.js UI"]) assert.ok(top.includes(k), "README version note: " + k);
  assert.ok(!top.includes("尚未发布") && !top.includes("待发布"), "README top no longer says unpublished/pending");
  assert.ok(!top.includes("npm 最新已发布 0.5.0") && !top.includes("latest 仍为 0.5.0"), "README top does not claim npm latest is 0.5.0");
  assert.ok(!top.includes("生产 UI 待") && !top.includes("待用户看 demo"));
  assert.ok(lines.some(l => l.startsWith("## 0.5.0 更新摘要")), "README 0.5.0 update summary present");
  const fix = lines.find(l => l.startsWith("> **P2 更正"));
  assert.ok(fix, "README P2 correction line present (history preview.3 snapshot)");
  for (const k of ["0.4.0-preview.3", "生产 client.js UI", "已同步用户确认的 demo rev.13", "未发布 npm", "已发布 0.4.0-preview.2 仍为旧行为", "FREE_SILENT", "300s", "静默转收费"]) assert.ok(fix.includes(k), "README P2 correction: " + k);
  assert.ok(!fix.includes("生产 UI 待"));
  const sidebarNote = lines.find(l => l.startsWith("> **P2 口径（0.4.0-preview.3") && l.includes("免费 PRW 开关"));
  assert.ok(sidebarNote, "README sidebar P2 note present (history preview.3 snapshot)");
  for (const k of ["0.4.0-preview.3", "后端+生产 UI", "未发布 npm", "已发布 0.4.0-preview.2 仍为旧行为", "旧 status.freePrw 标记·未生效", "重新验证", "取消", "改选候选", "Lead 只读"]) assert.ok(sidebarNote.includes(k), "README sidebar P2 note: " + k);
  assert.ok(!sidebarNote.includes("生产 UI 待"));
  noOld(readme, "README");
  assert.ok(!readme.includes("旧版标记·未生效"), "old UI wording is not kept as current");
  assert.ok(readme.includes("0.5.0 未实现边界"), "README states the unimplemented boundary");
  assert.ok(readme.includes("上下文耗尽自动搬家") && readme.includes("日常模式自动推进") && readme.includes("progress-table"), "README names the three unimplemented items as boundaries");
});

test("PREVIEW current section: 0.5.0 npm beta release summary + boundaries; preview.3 never-published history and published preview.2 history preserved in their own sections", () => {
  const preview = read("PREVIEW.md");
  const splitAt = preview.indexOf("## 历史：0.4.0-preview.3");
  assert.ok(splitAt > 0, "history section for preview.3 exists");
  const current = preview.slice(0, splitAt), history = preview.slice(splitAt);
  noOld(current, "PREVIEW current");
  for (const k of ["0.5.0", "已发布于 npm beta", "npm latest 仍为 0.3.0", "2026-12-30", "展示兼容", "付费兜底（可能收费）", "FREE_SILENT", "300s", "Lead 不写/不保证免费", "静默转收费", "不宣称全员免费/永久免费", "2026-12-28.2", "442b10e3", "MITNC-1.1"]) assert.ok(current.includes(k), "PREVIEW current: " + k);
  assert.ok(!current.includes("尚未发布") && !current.includes("待发布"), "PREVIEW current must not keep unpublished/pending wording");
  assert.ok(!current.includes("npm 最新已发布 0.5.0") && !current.includes("latest 为 0.5.0"), "PREVIEW does not claim npm latest is 0.5.0");
  for (const k of ["已发布 beta", "0.4.0-preview.2", "free_detector_unavailable", "旧行为", "0.4.0-preview.3 从未发布 npm"]) assert.ok(history.includes(k), "PREVIEW history: " + k);
  assert.ok(preview.includes("留言板底部 QQ 用户群社区卡片"), "community card stays documented");
});

test("CHANGELOG: top section is 0.5.0 (published to npm beta, 2026-12-30) with committed capabilities; headings unique; preview.3 is one history heading; preview.2/preview.1 history untouched", () => {
  const cl = read("CHANGELOG.md");
  const heads = cl.split(/\r?\n/).filter(l => l.startsWith("## "));
  assert.equal(new Set(heads).size, heads.length, "duplicate CHANGELOG headings");
  assert.equal(heads[0], "## 0.5.0 — 2026-12-30（已发布 npm beta）");
  assert.equal(heads.filter(h => h.includes("0.4.0-preview.2")).length, 1);
  assert.ok(heads.includes("## 0.4.0-preview.2 — preview (beta, 2026-12-28)"), "published preview.2 history heading preserved");
  assert.equal(heads.filter(h => h.includes("0.4.0-preview.3")).length, 1, "preview.3 is documented as one historical heading");
  assert.ok(heads.indexOf("## 0.4.0-preview.2 — preview (beta, 2026-12-28)") < heads.indexOf(heads.find(h => h.includes("0.4.0-preview.1"))), "preview.2 before preview.1");
  const splitAt = cl.indexOf("## 0.4.0-preview.3");
  const current = cl.slice(0, splitAt), history = cl.slice(splitAt);
  noOld(current, "CHANGELOG current");
  for (const k of ["0.5.0", "发布到 npm beta", "npm latest 仍为 0.3.0", "0.3.0", "0.4.0-preview.2", "不再 npm 发布", "MITNC-1.1", "圆桌规划与成本席", "成本席最小可实现动作审查", "paid-fallback", "付费兜底（可能收费）", "JSON 宽容读取", "展示兼容", "BOM", "动态扫描", "allowedModels", "侧边栏生产 UI 增量", "中文可读化", "React #31", "未实现", "文档同步状态"]) assert.ok(current.includes(k), "CHANGELOG current: " + k);
  assert.ok(!current.includes("尚未发布") && !current.includes("待发布"), "CHANGELOG current must not keep unpublished/pending wording");
  assert.ok(!current.includes("npm 最新已发布 0.5.0") && !current.includes("latest 0.5.0"), "CHANGELOG does not claim npm latest is 0.5.0");
  assert.ok(history.includes("free auto-detection / 300s fast check / auto assignment / route observation still not shipped"), "preview.2 old boundary text stays as history");
  assert.ok(history.includes("历史预览快照") && history.includes("从未发布 npm"), "preview.3 heading is historical and never-published");
  assert.ok(cl.includes("QQ 用户群") && cl.includes("799310080") && cl.includes("TERMS_VERSION"));
});

test("docs: ARCHITECTURE / ONE-PAGE (md + html) and SIDEBAR-V2 v2.3 describe the P2 production UI as implemented in 0.4.0-preview.3 (pending beta), preview.2 old behavior as history", () => {
  for (const f of ["docs/ARCHITECTURE.md", "docs/ARCHITECTURE.html", "docs/ONE-PAGE.md", "docs/ONE-PAGE.html"]) {
    const s = read(f);
    noOld(s, f);
    assert.ok(s.includes("0.4.0-preview.3"), f + " names preview.3");
    assert.ok(s.includes("生产 UI 已同步") || s.includes("已同步 P2 生产 UI"), f + " says production UI synced");
    assert.ok(s.includes("已发布 0.4.0-preview.2 仍为旧行为"), f + " keeps published preview.2 as old behavior");
  }
  const arch = read("docs/ARCHITECTURE.md");
  for (const k of ["OFF/DETECTING_FULL/FREE_SILENT/DEGRADED_FAST_WATCH/VERIFYING_RECOVERY/开启失败", "重新验证/取消/改选候选", "Lead 只读实际路由", "无演示控件/假数据"]) assert.ok(arch.includes(k), "ARCHITECTURE panel: " + k);
  const sidebar = read("docs/SIDEBAR-V2.md");
  assert.ok(sidebar.includes("## v2.3 预览版契约（0.4.0-preview.3，待发布 beta；P2 后端+生产 UI）"));
  const v23 = sidebar.slice(sidebar.indexOf("## v2.3"));
  for (const k of ["0.4.0-preview.3", "未发布 npm", "data-prw-free-switch", "data-prw-free-panel", "data-prw-free-adopt", "Lead 显示 `md.lead.route`", "旧 `status.freePrw` 不产生活动状态", "md.free.enabled", "静默转收费盲区", "不做乐观翻转", "free_no_revalidate_target", "无演示场景条/模拟按钮/假模型名/假数据"]) assert.ok(v23.includes(k), "SIDEBAR-V2 v2.3: " + k);
  assert.ok(sidebar.includes("## v2.2 预览版契约（0.4.0-preview.2，已发布 beta 历史）"), "v2.2 is marked history");
  assert.ok(sidebar.includes("0.4.0-preview.2") && !sidebar.includes("0.4.0-preview.1"), "SIDEBAR-V2 keeps preview.2 and does not add preview.1");
  assert.ok(sidebar.includes("留言板底部社区卡片"));
});

test("repo rules current status: SKILL.md, all four role prompts and cordis persona say P2 backend + production UI implemented in 0.4.0-preview.3 (unpublished npm; published preview.2 old behavior)", async () => {
  const skill = read("skills/multiagent-pipeline/SKILL.md");
  noOld(skill, "SKILL.md");
  assert.ok((skill.match(/0\.4\.0-preview\.3/g) || []).length >= 4, "SKILL.md current status updated in all four places");
  assert.ok(skill.includes("生产 UI 已实现") || skill.includes("规则文本+生产 UI 已实现"));
  assert.ok(skill.includes("已发布 0.4.0-preview.2 仍为旧行为"));
  assert.ok(skill.includes("不产生活动 plan") && skill.includes("静默转收费"), "P2 boundaries preserved");
  const lead = (await import("../lib/prw-roles/lead.mjs")).default.prompt;
  assert.ok(lead.includes("后端+生产 UI 已实现") && lead.includes("0.4.0-preview.3 未发布 npm") && lead.includes("已发布 0.4.0-preview.2 仍为旧行为"));
  assert.ok(!lead.includes("生产 UI 待 demo"));
  for (const role of ["pm", "review", "wh"]) {
    const p = (await import(`../lib/prw-roles/${role}.mjs?p2b-test=${Date.now()}`)).default.prompt;
    assert.ok(p.includes("已在 0.4.0-preview.3 实现（未发布 npm；已发布 0.4.0-preview.2 未包含"), `${role} status updated`);
    assert.ok(p.includes("不得宣称全员免费/永久免费"), `${role} keeps the no-free-claims rule`);
    assert.ok(!p.includes("在本预览版未启用"), `${role} does not say P2 is disabled in this preview`);
    assert.ok(p.includes("BRIEF REPORTING") && p.includes("INTAKE/GO GATE"), `${role} keeps the other rule lines`);
  }
  const yaml = read("cordis.patch.yml");
  assert.ok(yaml.includes("established in 0.4.0-preview.3") && yaml.includes("not published to npm") && yaml.includes("published 0.4.0-preview.2 is old behavior"));
  assert.ok(yaml.includes("never claim free/all-free/permanent-free") && yaml.includes("300s fast check only when degraded") && yaml.includes("Lead never written by PRW"));
  assert.ok(!yaml.includes("NOT shipped in 0.4.0-preview"));
  assert.ok(yaml.includes("excludedSkills: [official-plugins, personalized-pages, multiagent-pipeline, prw-decision, review]"), "daily isolation kept");
});

test("global rules (if present on this machine): ~/.dsh/AGENTS.md and ~/.dsh/skills/multiagent-pipeline/SKILL.md current status synced, no pending-UI wording", () => {
  const home = process.env.USERPROFILE || process.env.HOME || os.homedir();
  const files = [
    { abs: path.join(home, ".dsh", "AGENTS.md"), min: 3, label: "AGENTS.md" },
    { abs: path.join(home, ".dsh", "skills", "multiagent-pipeline", "SKILL.md"), min: 2, label: "global SKILL.md" },
  ];
  for (const f of files) {
    if (!fs.existsSync(f.abs)) continue;
    const s = fs.readFileSync(f.abs, "utf8");
    noOld(s, f.label);
    assert.ok((s.match(/0\.4\.0-preview\.3/g) || []).length >= f.min, `${f.label} current status updated in all places`);
    assert.ok(s.includes("未发布 npm") && s.includes("已发布 0.4.0-preview.2 仍为旧行为"), `${f.label} keeps unpublished/preview.2-old wording`);
    assert.ok(s.includes("静默转收费") && s.includes("不产生活动 plan"), `${f.label} keeps P2 boundaries`);
  }
});
