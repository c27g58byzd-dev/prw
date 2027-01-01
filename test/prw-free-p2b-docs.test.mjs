// 0.6.0 release/docs assertions (2027-01-01): 0.6.0 is published to npm latest and beta (2027-01-01); no GitHub release;
// 0.5.1 is previous history, 0.5.0 older history, 0.3.0 old latest history;
// 0.4.0-preview.3 is a never-published history snapshot merged into 0.5.0; the old beta 0.4.0-preview.2 stays historical old behavior.
// Installation docs cover the no-proxy China mainland path for the published 0.6.0 (npmmirror env/~/.npmrc, direct tgz,
// shasum via npm view, no hardcoded tarball hash) and keep the 0.5.1 historical package reference; engines DSH ^0.4.0-rc.1 / Node.js >=20.
// Tests 5-7 (docs/*, skills/lib/cordis, global rules) keep their historical assertions and add the 0.6.0 current status.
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

test("package version is 0.6.0 (published npm latest + beta 2027-01-01; no GitHub release); 0.5.1 is previous history", () => {
  const pkg = JSON.parse(read("package.json"));
  assert.equal(pkg.version, "0.6.0");
  assert.equal(pkg.name, "dsh-prw");
  assert.ok(pkg.files.includes("client.js") && pkg.files.includes("docs") && pkg.files.includes("lib") && pkg.files.includes("skills"));
  for (const [name, target] of [["prw-session-fresh", "bin/prw-session-fresh.mjs"], ["prw-peak", "bin/prw-peak.mjs"], ["prw-context-handoff", "bin/prw-context-handoff.mjs"]]) {
    assert.equal(pkg.bin[name], target, `bin ${name} mapping`);
    assert.ok(fs.existsSync(path.join(REPO, target)), `bin target exists: ${target}`);
  }
  const preview = read("PREVIEW.md");
  const lines = preview.split(/\r?\n/);
  const current = preview.slice(0, preview.indexOf("## 历史："));
  assert.ok(lines[0].includes("0.6.0"), "PREVIEW title names 0.6.0");
  assert.ok(lines[0].includes("已发布 npm latest 与 beta") && lines[0].includes("2027-01-01"), "PREVIEW title marks 0.6.0 published to npm latest/beta");
  assert.ok(current.includes("0.6.0 已发布于 npm latest 与 beta（2027-01-01）") && current.includes("未发布 GitHub release"), "PREVIEW states 0.6.0 is published on npm latest/beta with no GitHub release");
  assert.ok(!current.includes("0.6.0 开发中") && !current.includes("尚未发布 npm") && !current.includes("0.6.0 尚未发布"), "PREVIEW no longer says 0.6.0 is in development/unpublished");
  assert.ok(current.includes("0.5.1 已发布于 npm latest 与 beta"), "PREVIEW names 0.5.1 as published to npm latest and beta");
  assert.ok(current.includes("为上一版历史"), "PREVIEW marks 0.5.1 as previous history");
  assert.ok(current.includes("0.3.0 是旧 latest 历史"), "0.3.0 is described as the old latest history");
  assert.ok(current.includes("无需 `@beta`"), "PREVIEW current states @beta is not required");
  assert.ok(!current.includes("npm latest 仍为 0.3.0") && !current.includes("latest 仍为 0.3.0") && !current.includes("@beta 才是 0.5.0") && !current.includes("@beta` 才是 0.5.0") && !current.includes("@beta 才是 0.5.1"), "PREVIEW current does not keep the old latest/beta wording");
  assert.ok(current.includes("dsh-prw-0.6.0.tgz") && current.includes("npm view dsh-prw@0.6.0 dist.shasum"), "PREVIEW current offers the 0.6.0 tgz/shasum reference");
  assert.ok(!/\b[0-9a-f]{40}\b/.test(current), "PREVIEW current does not hardcode a tarball shasum");
  assert.ok(preview.includes("0.4.0-preview.3 从未发布 npm"), "preview.3 is described as never published (history)");
});

test("README current version note points to published 0.6.0 (npm latest/beta, 2027-01-01) with 0.5.1 history; 0.6.0 summary + quick reference carry committed facts and boundaries", () => {
  const readme = read("README.md");
  const lines = readme.split(/\r?\n/);
  const top = lines.find(l => l.startsWith("> **版本区分**"));
  assert.ok(top, "README version note present");
  for (const k of ["0.6.0", "已发布 npm latest 与 beta（2027-01-01）", "0.5.1", "0.5.0", "0.3.0 是旧 latest 历史", "0.4.0-preview.2 是旧 beta 历史", "0.4.0-preview.3 从未发布", "beta", "P2 免费 PRW", "生产 client.js UI", "已发布包内容以 npm 为准"]) assert.ok(top.includes(k), "README version note: " + k);
  assert.ok(!top.includes("开发中") && !top.includes("尚未发布 npm"), "README top no longer says 0.6.0 is in development/unpublished");
  assert.ok(!top.includes("仍为 dsh-prw@0.3.0") && !top.includes("latest 仍为 0.3.0") && !top.includes("@latest 仍为 0.3.0"), "README top no longer keeps npm latest at 0.3.0");
  assert.ok(!top.includes("生产 UI 待") && !top.includes("待用户看 demo"));
  assert.ok(lines.some(l => l.startsWith("## 0.6.0 更新摘要（已发布 npm latest 与 beta，2027-01-01）")), "README 0.6.0 update summary present");
  assert.ok(lines.some(l => l.startsWith("## 0.5.1 历史摘要（已发布 npm latest 与 beta")), "README 0.5.1 summary marked historical");
  assert.ok(lines.some(l => l.startsWith("## 0.5.0 功能摘要（历史版本，已在 0.5.1 包含）")), "README 0.5.0 summary marked historical");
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
  assert.ok(readme.includes("0.5.0 未实现边界"), "README states the historic unimplemented boundary");
  assert.ok(readme.includes("上下文") && readme.includes("自动搬家") && readme.includes("日常模式自动推进") && readme.includes("progress-table"), "README names the updated boundary items");
  const sec06 = readme.slice(readme.indexOf("## 0.6.0 更新摘要"), readme.indexOf("## 0.5.1 历史摘要"));
  for (const k of ["f9c32dd", "121e957", "985f634", "1a812cf", "prw-session-fresh", "prw-peak", "prw-context-handoff", "/api/prw-progress/peak", "/api/prw-progress/handoff", "peak_hours_corrupt", "handoff_title_exhausted", "handoff_followup_failed", "自动错峰", "峰值询问提示条", "搬家设置控件", "自动切换前端会话", "真实 DSH 桌面端到端搬家", "已发布于 npm latest 与 beta（2027-01-01）", "未发布 GitHub release", "npm view dsh-prw@0.6.0 dist.shasum"]) assert.ok(sec06.includes(k), "README 0.6.0 summary: " + k);
  assert.ok(!sec06.includes("0.6.0 尚未发布") && !sec06.includes("0.6.0 仍未发布") && !sec06.includes("0.6.0 开发中"), "README 0.6.0 summary no longer says unpublished/in development");
  assert.ok(readme.includes("## 0.6.0 新增命令、接口与字体路由速查"), "README command/API/font quick reference present");
  assert.ok(readme.includes("## 圆桌席位（0.5.0 起已发布；0.6.0 沿用）"), "README roundtable heading no longer says 0.4.0-preview.3 unpublished");
});

test("PREVIEW current section: 0.6.0 published npm latest/beta (2027-01-01; no GitHub release), install path + boundaries; 0.5.1/preview.3/preview.2 history preserved in their own sections", () => {
  const preview = read("PREVIEW.md");
  const histStart = preview.indexOf("## 历史：");
  assert.ok(histStart > 0, "history marker exists");
  const current = preview.slice(0, histStart);
  const history051 = preview.slice(preview.indexOf("## 历史：0.5.1"), preview.indexOf("## 历史：0.4.0-preview.3"));
  const history = preview.slice(preview.indexOf("## 历史：0.4.0-preview.3"));
  noOld(current, "PREVIEW current");
  for (const k of ["0.6.0", "已发布于 npm latest 与 beta（2027-01-01）", "未发布 GitHub release", "0.5.1 已发布于 npm latest 与 beta", "为上一版历史", "0.3.0 是旧 latest 历史", "2026-12-31", "2026-12-30", "无需 `@beta`", "registry.npmmirror.com", "dsh-prw-0.6.0.tgz", "npm view dsh-prw@0.6.0 dist.shasum", "dsh-prw-0.5.1.tgz", "npm view dsh-prw@0.5.1 dist.shasum", "f9c32dd", "121e957", "985f634", "1a812cf", "prw-session-fresh", "prw-peak", "prw-context-handoff", "handoff_title_exhausted", "handoff_followup_failed", "不会自动切换界面", "自动错峰", "峰值询问提示条", "搬家设置控件", "自动切换前端会话", "真实 DSH 桌面端到端搬家", "2026-12-28.2", "442b10e3", "MITNC-1.1"]) assert.ok(current.includes(k), "PREVIEW current: " + k);
  assert.ok(!current.includes("0.6.0 开发中") && !current.includes("0.6.0 尚未发布") && !current.includes("尚未发布 npm"), "PREVIEW current no longer says 0.6.0 is in development/unpublished");
  assert.ok(!/\b[0-9a-f]{40}\b/.test(current), "PREVIEW current does not hardcode a tarball shasum");
  assert.ok(!current.includes("npm latest 仍为 0.3.0") && !current.includes("latest 仍为 0.3.0") && !current.includes("@beta 才是 0.5.0"), "PREVIEW current no longer keeps latest=0.3.0 / @beta-required wording");
  assert.ok(preview.includes("0.4.0-preview.3 从未发布 npm"), "preview.3 never-published history note preserved");
  assert.ok(history051.includes("已发布 npm latest 与 beta") && history051.includes("0.5.1"), "0.5.1 history section keeps its published status");
  for (const k of ["展示兼容", "付费兜底（可能收费）", "FREE_SILENT", "300s", "Lead 不写/不保证免费", "静默转收费", "不宣称全员免费/永久免费", "大白话简介", "无代理/国内镜像安装"]) assert.ok(history051.includes(k), "PREVIEW 0.5.1 history: " + k);
  for (const k of ["已发布 beta", "0.4.0-preview.2", "free_detector_unavailable", "旧行为", "0.4.0-preview.3 从未发布 npm"]) assert.ok(history.includes(k), "PREVIEW history: " + k);
  assert.ok(preview.includes("留言板底部 QQ 用户群社区卡片"), "community card stays documented (history preview.2)");
});

test("CHANGELOG: top section is 0.6.0 (published npm latest/beta 2027-01-01; no GitHub release) with committed backend facts; headings unique; 0.5.1/0.5.0 historical headings preserved; preview.3/preview.2/preview.1 history untouched", () => {
  const cl = read("CHANGELOG.md");
  const heads = cl.split(/\r?\n/).filter(l => l.startsWith("## "));
  assert.equal(new Set(heads).size, heads.length, "duplicate CHANGELOG headings");
  assert.equal(heads[0], "## 0.6.0 — 2026-12-31（已发布 npm latest 与 beta，2027-01-01）");
  assert.ok(heads[0].includes("已发布 npm latest 与 beta") && heads[0].includes("2027-01-01"), "0.6.0 heading marks the npm latest/beta release");
  assert.ok(heads.includes("## 0.5.1 — 2026-12-31（已发布 npm latest 与 beta）"), "0.5.1 published history heading preserved");
  assert.ok(heads.includes("## 0.5.0 — 2026-12-30（历史版本；曾发布 npm latest 与 beta，已被 0.5.1 取代）"), "0.5.0 heading is historical");
  assert.equal(heads.filter(h => h.includes("0.4.0-preview.2")).length, 1);
  assert.ok(heads.includes("## 0.4.0-preview.2 — preview (beta, 2026-12-28)"), "published preview.2 history heading preserved");
  assert.equal(heads.filter(h => h.includes("0.4.0-preview.3")).length, 1, "preview.3 is documented as one historical heading");
  assert.ok(heads.indexOf("## 0.4.0-preview.2 — preview (beta, 2026-12-28)") < heads.indexOf(heads.find(h => h.includes("0.4.0-preview.1"))), "preview.2 before preview.1");
  const top06 = cl.slice(0, cl.indexOf("## 0.5.1 — 2026-12-31"));
  for (const k of ["0.6.0", "已发布于 npm latest 与 beta（2027-01-01）", "未发布 GitHub release", "f9c32dd", "121e957", "985f634", "1a812cf", "prw-session-fresh", "prw-peak", "prw-context-handoff", "peak_hours_corrupt", "handoff_title_exhausted", "handoff_followup_failed", "自动错峰", "峰值询问提示条", "搬家设置控件", "自动切换前端会话", "真实 DSH 桌面端到端搬家", "MITNC-1.1", "未验证"]) assert.ok(top06.includes(k), "CHANGELOG 0.6.0 slice: " + k);
  assert.ok(!top06.includes("0.6.0 开发中") && !top06.includes("0.6.0 尚未发布") && !top06.includes("0.6.0 仍未发布"), "CHANGELOG 0.6.0 no longer says unpublished/in development");
  const splitAt = cl.indexOf("## 0.4.0-preview.3");
  const earlier = cl.slice(0, splitAt), history = cl.slice(splitAt);
  noOld(cl.slice(0, cl.indexOf("## 0.5.1 — 2026-12-31")), "CHANGELOG 0.6.0 section");
  for (const k of ["0.5.1", "已发布 npm latest 与 beta", "0.3.0 是旧 latest 历史", "旧 beta 0.4.0-preview.2", "无需 `@beta`", "2c9d79f", "61143ab", "tarball 已定格", "不包含", "GitHub 最新为准", "不再 npm 发布", "大白话简介", "无代理/镜像安装", "em dash", "发布后文档更正", "0.5.0 全部功能"]) assert.ok(earlier.includes(k), "CHANGELOG 0.5.x history: " + k);
  assert.ok(!earlier.includes("npm latest 仍为 0.3.0") && !earlier.includes("latest 仍为 0.3.0") && !earlier.includes("@beta 才是 0.5.0"), "CHANGELOG 0.5.x history no longer keeps latest=0.3.0 / @beta-required wording");
  assert.ok(history.includes("free auto-detection / 300s fast check / auto assignment / route observation still not shipped"), "preview.2 old boundary text stays as history");
  assert.ok(history.includes("历史预览快照") && history.includes("从未发布 npm"), "preview.3 heading is historical and never-published");
  assert.ok(cl.includes("QQ 用户群") && cl.includes("799310080") && cl.includes("TERMS_VERSION"));
});

test("install docs: README/PREVIEW carry the published 0.6.0 install path (latest=0.6.0, no @beta needed; npmmirror env/~/.npmrc/direct tgz, shasum via npm view, no hardcoded hash), keep 0.5.1 as previous history; desktop Plugins page, TLS/hosts bans and current engines kept", () => {
  const pkg = JSON.parse(read("package.json"));
  assert.equal(pkg.version, "0.6.0", "version is 0.6.0 for this docs round");
  assert.equal(pkg.engines.dsh, "^0.4.0-rc.1", "package engines.dsh unchanged");
  assert.equal(pkg.engines.node, ">=20", "package engines.node unchanged");
  const readme = read("README.md");
  const preview = read("PREVIEW.md");
  const previewCurrent = preview.slice(0, preview.indexOf("## 历史："));
  assert.ok(!readme.includes("^0.3.0-rc.4"), "README no longer claims DSH ^0.3.0-rc.4 as the requirement");
  assert.ok(!previewCurrent.includes("^0.3.0-rc.4"), "PREVIEW current section no longer claims DSH ^0.3.0-rc.4");
  // README install section (between the "## 安装与开始" heading and the next "## " heading)
  const start = readme.indexOf("## 安装与开始");
  assert.ok(start > 0, "README install section present");
  const rest = readme.slice(start + 1);
  const next = rest.search(/\n## /);
  const install = next > 0 ? rest.slice(0, next) : rest;
  for (const k of [
    "DSH `^0.4.0-rc.1`", "Node.js ≥20",
    "dsh plugin --profile web add dsh-prw", "无需 `@beta`",
    "「插件」页", "`dsh-prw`", "「更新」", "以 DSH 版本界面为准",
    "### 无代理 / 中国大陆网络安装",
    "https://registry.npmmirror.com", "NPM_CONFIG_REGISTRY", "$env:NPM_CONFIG_REGISTRY = 'https://registry.npmmirror.com'",
    "registry=https://registry.npmmirror.com", "~/.npmrc",
    "https://registry.npmmirror.com/dsh-prw/-/dsh-prw-0.6.0.tgz",
    "npm view dsh-prw@0.6.0 dist.shasum", "dsh-prw-0.5.1.tgz", "npm view dsh-prw@0.5.1 dist.shasum", "镜像页面为准",
    "不要关闭 SSL 校验", "不要改 hosts", "来源不明",
    "重启 DSH", "PRW", "日常模式",
    "0.6.0 已发布于 npm latest 与 beta（2027-01-01）", "未发布 GitHub release", "`latest` → 0.6.0",
  ]) assert.ok(install.includes(k), "README install section: " + k);
  assert.ok(!install.includes("0.6.0 尚未发布") && !install.includes("0.6.0 开发中") && !install.includes("没有 0.6.0 的 tgz/shasum"), "README install section no longer says 0.6.0 is unpublished");
  assert.ok(!/\b[0-9a-f]{40}\b/.test(install), "README install section does not hardcode a tarball shasum");
  assert.ok(!install.includes("@beta 才是 0.5.0") && !install.includes("@beta 才是 0.5.1") && !install.includes("@latest 仍为 0.3.0") && !install.includes("npm latest 仍为 0.3.0"), "README install section keeps no old @beta/latest wording");
  assert.ok(!install.includes("insecure") && !install.includes("--strict-ssl=false") && !install.includes("strict-ssl=false"), "README install section never suggests disabling SSL verification");
  assert.ok(!install.includes("hosts 文件") && !install.includes("修改 hosts"), "README install section never suggests editing hosts");
  // PREVIEW install/upgrade section: current section (before history) carries the same no-proxy path for published 0.5.1 and states 0.6.0 is unpublished.
  for (const k of [
    "dsh plugin --profile web add dsh-prw", "无需 `@beta`",
    "https://registry.npmmirror.com", "NPM_CONFIG_REGISTRY", "$env:NPM_CONFIG_REGISTRY = 'https://registry.npmmirror.com'",
    "registry=https://registry.npmmirror.com", "~/.npmrc",
    "https://registry.npmmirror.com/dsh-prw/-/dsh-prw-0.6.0.tgz",
    "npm view dsh-prw@0.6.0 dist.shasum", "镜像页面为准", "dsh-prw-0.5.1.tgz", "npm view dsh-prw@0.5.1 dist.shasum",
    "不要关闭 SSL 校验", "不要改 hosts", "来源不明", "「插件」页", "重启 DSH", "`latest` → **0.6.0**",
    "0.6.0 已发布于 npm latest 与 beta（2027-01-01）", "未发布 GitHub release",
  ]) assert.ok(previewCurrent.includes(k), "PREVIEW current install/upgrade: " + k);
  assert.ok(!previewCurrent.includes("0.6.0 尚未发布") && !previewCurrent.includes("0.6.0 开发中"), "PREVIEW current no longer says 0.6.0 is unpublished");
  assert.ok(!/\b[0-9a-f]{40}\b/.test(previewCurrent), "PREVIEW current does not hardcode a tarball shasum");
  assert.ok(!previewCurrent.includes("@beta 才是 0.5.0") && !previewCurrent.includes("@beta 才是 0.5.1") && !previewCurrent.includes("@latest 仍为 0.3.0") && !previewCurrent.includes("npm latest 仍为 0.3.0"), "PREVIEW current keeps no old @beta/latest wording");
  // README/PREVIEW must not suggest disabling TLS verification or hosts hacks.
  for (const [label, s] of [["README", readme], ["PREVIEW", previewCurrent]]) {
    assert.ok(!/strict-ssl\s*=\s*false/i.test(s) && !/NODE_TLS_REJECT_UNAUTHORIZED\s*=\s*0/.test(s) && !/--strict-ssl=false/i.test(s), label + " never suggests disabling SSL verification");
  }
});

test("locale descriptions (zh/en) stay the short plain-language blurb (no version numbers/术语墙), keep daily-mode, and drop old latest-0.3.0 current wording", () => {
  const zh = JSON.parse(read("locale/zh.json"));
  const en = JSON.parse(read("locale/en.json"));
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort(), "locale top-level keys stay identical");
  assert.deepEqual(Object.keys(zh.meta).sort(), Object.keys(en.meta).sort(), "locale meta keys stay identical");
  const zhDesc = zh.meta.description;
  const enDesc = en.meta.description;
  // zh: short plain language, 100-200 Han chars
  for (const k of ["PRW", "DeepSeek Harness", "日常模式", "可能收费", "不保证结果", "DSH", "接口密钥", "额度"]) assert.ok(zhDesc.includes(k), `locale/zh.json description: ` + k);
  assert.ok(!zhDesc.includes("0.5.0") && !zhDesc.includes("0.5.1") && !zhDesc.includes("0.6.0") && !zhDesc.includes("已发布于") && !zhDesc.includes("圆桌规划先行"), `locale/zh.json drops old status/术语墙: ${zhDesc.slice(0, 120)}`);
  const zhHan = (zhDesc.match(/[\u4e00-\u9fff]/g) || []).length;
  assert.ok(zhHan >= 100 && zhHan <= 200, `zh description Han char count ${zhHan} should be 100-200`);
  // en: short plain language, <700 chars
  for (const k of ["PRW", "DeepSeek Harness", "daily-mode", "may cost money", "does not guarantee results", "Models", "API keys", "quota"]) assert.ok(enDesc.includes(k), `locale/en.json description: ` + k);
  assert.ok(!enDesc.includes("0.5.0") && !enDesc.includes("0.5.1") && !enDesc.includes("0.6.0") && !enDesc.includes("published to npm") && !enDesc.includes("roundtable planning first"), `locale/en.json drops old status/术语墙: ${enDesc.slice(0, 120)}`);
  assert.ok(enDesc.length < 700, `en description length ${enDesc.length} should be < 700`);
  // keys consistent, titles no version numbers
  assert.ok(!zh.meta.title.includes("0.5.0") && !zh.meta.title.includes("0.5.1") && !zh.meta.title.includes("0.6.0"), "zh title drops version number");
  assert.ok(!en.meta.title.includes("0.5.0") && !en.meta.title.includes("0.5.1") && !en.meta.title.includes("0.6.0"), "en title drops version number");
  assert.ok(zhDesc.includes("daily-mode") && enDesc.includes("daily-mode"), "both locales keep daily-mode");
  assert.ok(!zhDesc.includes("npm latest 仍为 0.3.0") && !zhDesc.includes("npm latest remains 0.3.0"), "locale/zh.json drops old latest=0.3.0 current wording");
  assert.ok(!enDesc.includes("npm latest remains 0.3.0") && !enDesc.includes("npm latest 仍为 0.3.0"), "locale/en.json drops old latest-0.3.0 current wording");
  assert.ok(!zhDesc.includes("尚未发布") && !zhDesc.includes("待发布") && !zhDesc.includes("pending publication"), "locale/zh.json does not say unpublished/pending");
  assert.ok(!enDesc.includes("尚未发布") && !enDesc.includes("待发布") && !enDesc.includes("pending publication"), "locale/en.json does not say unpublished/pending");
  // descriptions are the NEW short blurb, not the old long text
  assert.ok(zhDesc.length < 600 && enDesc.length < 700, "locale descriptions are rewritten into short blurbs in this round");
  assert.ok(!zhDesc.includes("圆桌规划先行") && !enDesc.includes("roundtable planning first"), "old 术语墙 phrases removed");
});

test("docs: ARCHITECTURE / ONE-PAGE (md + html) and SIDEBAR-V2 carry the 0.6.0 current status (published npm latest/beta 2027-01-01, no GitHub release, Phase-2 UI not done) while keeping preview.3/preview.2 history", () => {
  for (const f of ["docs/ARCHITECTURE.md", "docs/ARCHITECTURE.html", "docs/ONE-PAGE.md", "docs/ONE-PAGE.html"]) {
    const s = read(f);
    noOld(s, f);
    assert.ok(s.includes("0.6.0"), f + " names 0.6.0");
    assert.ok(s.includes("已发布 npm latest 与 beta") && s.includes("未发布 GitHub release") && s.includes("0.5.1"), f + " states 0.6.0 published on npm latest/beta with no GitHub release / 0.5.1 history");
    assert.ok(s.includes("未做 UI") || s.includes("UI 未做") || s.includes("UI 未实现") || s.includes("Phase 2"), f + " states the remaining Phase-2 UI / not-done boundary");
    assert.ok(s.includes("自动错峰") && s.includes("上下文") && s.includes("HANDOFF"), f + " covers 0.6.0 capabilities");
    assert.ok(s.includes("0.4.0-preview.3"), f + " keeps preview.3 history mention");
    assert.ok(s.includes("已发布 0.4.0-preview.2 仍为旧行为"), f + " keeps published preview.2 as old behavior");
    assert.ok(!s.includes("0.6.0 开发中") && !s.includes("尚未发布 npm"), f + " no longer says 0.6.0 is in development/unpublished");
  }
  const arch = read("docs/ARCHITECTURE.md");
  for (const k of ["OFF/DETECTING_FULL/FREE_SILENT/DEGRADED_FAST_WATCH/VERIFYING_RECOVERY/开启失败", "重新验证/取消/改选候选", "Lead 只读实际路由", "无演示控件/假数据"]) assert.ok(arch.includes(k), "ARCHITECTURE panel: " + k);
  for (const k of ["## 0.6.0 当前状态（2027-01-01；已发布 npm latest 与 beta，未发布 GitHub release，UI 已实现双语与精简）", "/api/prw-progress/peak", "/api/prw-progress/handoff", "prw-session-fresh", "prw-peak", "prw-context-handoff", "handoff_title_exhausted", "handoff_followup_failed", "不会自动切换", "真实 DSH 桌面端到端搬家", "未做 UI"]) assert.ok(arch.includes(k), "ARCHITECTURE 0.6.0: " + k);
  const onepage = read("docs/ONE-PAGE.md");
  for (const k of ["## 2027-01-01 0.6.0 当前状态（已发布 npm latest 与 beta，未发布 GitHub release，UI 已实现双语与精简）", "不建 schedule", "prw-session-fresh", "prw-peak", "prw-context-handoff", "handoff_title_exhausted"]) assert.ok(onepage.includes(k), "ONE-PAGE 0.6.0: " + k);
  const sidebar = read("docs/SIDEBAR-V2.md");
  assert.ok(sidebar.includes("## v2.3 预览版契约（0.4.0-preview.3，待发布 beta；P2 后端+生产 UI）"));
  const v23 = sidebar.slice(sidebar.indexOf("## v2.3"));
  for (const k of ["0.4.0-preview.3", "未发布 npm", "data-prw-free-switch", "data-prw-free-panel", "data-prw-free-adopt", "Lead 显示 `md.lead.route`", "旧 `status.freePrw` 不产生活动状态", "md.free.enabled", "静默转收费盲区", "不做乐观翻转", "free_no_revalidate_target", "无演示场景条/模拟按钮/假模型名/假数据"]) assert.ok(v23.includes(k), "SIDEBAR-V2 v2.3: " + k);
  assert.ok(sidebar.includes("## v2.2 预览版契约（0.4.0-preview.2，已发布 beta 历史）"), "v2.2 is marked history");
  assert.ok(sidebar.includes("0.4.0-preview.2") && !sidebar.includes("0.4.0-preview.1"), "SIDEBAR-V2 keeps preview.2 and does not add preview.1");
  assert.ok(sidebar.includes("留言板底部社区卡片"));
  assert.ok(sidebar.includes("## 0.6.0 现状（2027-01-01；已发布 npm latest 与 beta，未发布 GitHub release，UI 已实现双语与精简）"), "SIDEBAR-V2 0.6.0 status section present");
  for (const k of ["Phase 2（仍未做）", "自动错峰", "峰值询问提示条", "搬家设置控件", "自动切换前端会话", "/api/prw-progress/peak", "/api/prw-progress/handoff", "handoff_followup_failed", "真实 DSH 桌面端到端搬家"]) assert.ok(sidebar.includes(k), "SIDEBAR-V2 0.6.0: " + k);
});

test("repo rules current status: SKILL.md, Lead prompt and cordis persona carry the 0.6.0 rules (fresh intake / peak hours / context handoff) and P2 status (preview.3 shipped in 0.5.0; npm latest/beta 0.5.1; 0.6.0 in development)", async () => {
  const skill = read("skills/multiagent-pipeline/SKILL.md");
  noOld(skill, "SKILL.md");
  assert.ok((skill.match(/0\.4\.0-preview\.3/g) || []).length >= 4, "SKILL.md keeps all four P2 status places");
  assert.ok(skill.includes("生产 UI 已实现") || skill.includes("规则文本+生产 UI 已实现"));
  assert.ok(skill.includes("已发布 0.4.0-preview.2 仍为旧行为"));
  assert.ok(skill.includes("不产生活动 plan") && skill.includes("静默转收费"), "P2 boundaries preserved");
  assert.ok((skill.match(/已并入 0\.5\.0 发布/g) || []).length >= 4, "all four P2 status places say preview.3 shipped in 0.5.0");
  assert.ok(skill.includes("当前 npm latest/beta 为 0.5.1") && skill.includes("0.6.0 开发中、未发布 npm"), "P2 status says 0.5.1 is latest/beta and 0.6.0 is unpublished");
  assert.ok(!skill.includes("0.4.0-preview.3，未发布 npm") && !skill.includes("当前状态（未发布 npm）"), "no stale 'preview.3 unpublished' current status remains");
  for (const k of ["## 15. 0.6.0 规则（intake 新鲜度 / 峰值谷值错峰 / 上下文达阈值自动搬家）", "node bin/prw-session-fresh.mjs <sessionId>", "≤9", "≥10", "unknown", "不得建议用户新开会话", "node bin/prw-peak.mjs status", "ask_user_question", "暂停到谷值（默认）", "继续本次", "本时段继续", "auto=true", "auto=false", "schedule_create", "schedule_edit", "1000000", "HANDOFF.md", "HANDOFF.json", "YYYYMMDD", "a…z", "handoff_title_exhausted", "不会自动切换界面", "每个 root 只成功搬一次", "prw-lead", "/api/prw-progress/peak", "/api/prw-progress/handoff", "未验证"]) assert.ok(skill.includes(k), "multiagent-pipeline skill 0.6.0 rules: " + k);
  const decision = read("skills/prw-decision/SKILL.md");
  assert.ok(decision.includes("0.6.0 备注") && decision.includes("multiagent-pipeline` §15") && decision.includes("不重开已冻结的圆桌"), "prw-decision cross-reference present");
  assert.ok(decision.includes("PRW 圆桌") && decision.includes("圆桌不执行"), "prw-decision keeps its method text");
  const lead = (await import("../lib/prw-roles/lead.mjs")).default.prompt;
  assert.ok(lead.includes("后端+生产 UI 已实现") && lead.includes("首次落地、随 0.5.0 发布") && lead.includes("当前 npm latest/beta 为 0.5.1") && lead.includes("0.6.0 开发中、未发布 npm") && lead.includes("已发布 0.4.0-preview.2 仍为旧行为"), "lead P2 status updated");
  assert.ok(!lead.includes("生产 UI 待 demo"));
  for (const k of ["0.6.0 RULES (2026-12-31", "INTAKE FRESHNESS", "prw-session-fresh.mjs", "MUST NOT suggest opening a new session", "not-fresh", "unknown", "PEAK HOURS", "ask_user_question", "暂停到谷值（默认）", "继续本次", "本时段继续", "auto=true", "auto=false", "schedule_create", "schedule_edit", "CONTEXT HANDOFF", "1000000", "HANDOFF.md", "HANDOFF.json", "YYYYMMDD", "handoff_title_exhausted", "handoff_followup_failed", "不会自动切换界面", "NOT reopen the frozen roundtable", "NOT implemented", "NOT verified"]) assert.ok(lead.includes(k), "lead 0.6.0 rules: " + k);
  for (const role of ["pm", "review", "wh"]) {
    const p = (await import(`../lib/prw-roles/${role}.mjs?p2b-test=${Date.now()}`)).default.prompt;
    assert.ok(p.includes("已在 0.4.0-preview.3 实现（未发布 npm；已发布 0.4.0-preview.2 未包含"), `${role} status line preserved (unchanged roles)`);
    assert.ok(p.includes("不得宣称全员免费/永久免费"), `${role} keeps the no-free-claims rule`);
    assert.ok(!p.includes("在本预览版未启用"), `${role} does not say P2 is disabled in this preview`);
    assert.ok(p.includes("BRIEF REPORTING") && p.includes("INTAKE/GO GATE"), `${role} keeps the other rule lines`);
  }
  const yaml = read("cordis.patch.yml");
  assert.ok(yaml.includes("established in 0.4.0-preview.3") && yaml.includes("shipped in 0.5.0") && yaml.includes("npm latest/beta is 0.5.1") && yaml.includes("0.6.0 in development, not yet published to npm") && yaml.includes("published 0.4.0-preview.2 is old behavior"));
  assert.ok(yaml.includes("never claim free/all-free/permanent-free") && yaml.includes("300s fast check only when degraded") && yaml.includes("Lead never written by PRW"));
  assert.ok(!yaml.includes("NOT shipped in 0.4.0-preview"));
  assert.ok(yaml.includes("excludedSkills: [official-plugins, personalized-pages, multiagent-pipeline, prw-decision, review]"), "daily isolation kept");
  const [prwPart, dailyPart] = yaml.split("id: preset-daily-mode");
  assert.ok(prwPart.includes("0.6.0 RULES (2026-12-31") && !dailyPart.includes("0.6.0 RULES (2026-12-31"), "0.6.0 rules only in the PRW persona");
  for (const k of ["INTAKE FRESHNESS", "prw-session-fresh", "PEAK HOURS", "ask_user_question", "暂停到谷值（默认）", "继续本次", "本时段继续", "auto=true", "auto=false", "schedule_create", "schedule_edit", "CONTEXT HANDOFF", "thresholdTokens=1000000", "HANDOFF.md", "HANDOFF.json", "YYYYMMDD", "handoff_title_exhausted", "不会自动切换界面", "NOT verified"]) assert.ok(prwPart.includes(k), "PRW persona 0.6.0: " + k);
});

test("global rules (if present on this machine): ~/.dsh/AGENTS.md and ~/.dsh/skills/multiagent-pipeline/SKILL.md keep their current synced status (Lead handles the global sync separately, not changed by this PM)", () => {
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
