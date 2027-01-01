// PM-40 readability tests: English stage/sentence hints + default-collapsed originals,
// object-shaped blockers, real task-status shapes, normal Chinese unchanged, and metadata localization.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(HERE, "..");
const SOURCE = fs.readFileSync(path.join(REPO, "client.js"), "utf8");

const fakeReact = {
  createElement(type, props, ...children) {
    for (const c of children) assertReactChild(c, type);
    const merged = { ...(props ?? {}) };
    if (children.length === 1) merged.children = children[0]; else if (children.length > 1) merged.children = children;
    return { type, props: merged };
  },
  useState(initial) { return [typeof initial === "function" ? initial() : initial, () => {}]; },
  useEffect() {}, useCallback(fn) { return fn; }, useRef(initial) { return { current: initial }; },
};
function assertReactChild(c, parent) {
  if (c === null || c === undefined || typeof c === "boolean" || typeof c === "string" || typeof c === "number") return;
  if (Array.isArray(c)) { c.forEach((x) => assertReactChild(x, parent)); return; }
  if (typeof c === "object" && typeof c.type !== "undefined" && c.props && typeof c.props === "object") return;
  throw new Error("Invalid React child under <" + String(parent) + ">: " + (c && typeof c === "object" ? Object.keys(c).join(",") : typeof c));
}
globalThis.window = { __ModuleLoader__: { load(def) { globalThis.__prwReadabilityDef = def; } } };
await import(new URL("../client.js?readability=" + Date.now() + Math.random(), import.meta.url).href);
delete globalThis.window;
const T = globalThis.__prwReadabilityDef.factory((name) => { if (name === "react") return fakeReact; throw new Error("unexpected client require: " + name); }).__test;

function textOf(node, out = []) {
  if (node === null || node === undefined || node === false || node === true) return out;
  if (typeof node === "string" || typeof node === "number") { out.push(String(node)); return out; }
  if (Array.isArray(node)) { for (const n of node) textOf(n, out); return out; }
  if (typeof node === "object") textOf(node.props?.children, out);
  return out;
}
const text = (node) => textOf(node).join("|");
function find(node, pred, out = []) { if (!node || typeof node !== "object") return out; if (Array.isArray(node)) { node.forEach((n) => find(n, pred, out)); return out; } if (pred(node)) out.push(node); find(node.props?.children, pred, out); return out; }
const byAttr = (tree, attr, value) => find(tree, (n) => n.props && (value === undefined ? n.props[attr] !== undefined : n.props[attr] === value));

const PLAN_ITEMS = [
  { id: "phase-1", type: "phase", title: "阶段 1", status: "done", percent: 100, children: [{ id: "t1", type: "task", title: "完成项", status: "done", percent: 100, percentKnown: true, step: "完成" }] },
  { id: "phase-2", type: "phase", title: "阶段 2", status: "running", percent: 50, children: [{ id: "t2", type: "task", title: "进行项", status: "running", percent: 50, percentKnown: true, step: "进行中" }] },
];
const PLAN_VIEW = { schemaVersion: 1, kind: "plan", source: "execution-plan.json", fixedThreePhases: true, legacy: false, items: PLAN_ITEMS, blocks: [], planPercent: 50, statusPercent: 50, consistency: { statusPercent: 50, planPercent: 50, diff: 0, match: true }, phases: [], warnings: [], degraded: false };
const NO_VIEW = { schemaVersion: 1, kind: "none", source: null, fixedThreePhases: false, legacy: false, items: [], blocks: [], planPercent: null, statusPercent: 0, consistency: null, warnings: [], degraded: false };
function projectModel(statusOver = {}, view = PLAN_VIEW) {
  return {
    status: { title: "演示项目", stage: "build", percent: 50, ...statusOver },
    executionView: view, execution: T.derivePlan(PLAN_ITEMS), fullExecution: null, loading: false, selected: "demo",
    prefs: { ...T.DEFAULT_PREFS }, phaseOpen: {}, groupOpen: {}, planOpen: false, warnings: [], degraded: false,
    onTogglePhase() {}, onToggleGroup() {}, onTogglePlan() {}, onEvidenceJump() {},
  };
}

const DSH_SYNC_STATUS = {
  title: "dsh同步 — 最小实用版（安全同步）+ 自动上传反馈 + 生产 UI",
  stage: "MINIMAL (round 7 frozen) + auto-upload feedback: all module/test-level complete — sync core F1–F6, R2 key backup, R3, D1–D4 feedback backend PASS 91.20, D5 production client UI + host message board PASS 91.50 (sidebar.panellist+main keyed dsh-sync, 3 tabs Sync|Settings|Feedback, consent gate, PRW-identical board + QQ card); client 3/3 host 39/39 adapter 24/24 protocol 21/21 exit0",
  percent: 100,
  current: "Review v5 PASS 88.90 — exact r5 dsh-sync@0.1.0-test.1 (73 files 740190 B; pack 73/356946/shasum 52484afa…; tests 51 files 112 + hub 6/6; smoke 8/8; parseMarketIndex PASS) approved for Lead-only publish to GitHub/npm --tag test/market. PM has not published/pushed/installed; non-blocking OBS recorded.",
  next: "Lead executes publish (GitHub repo c27g58byzd-dev/dsh-sync push, npm publish --tag test --access public --registry=https://registry.npmjs.org, market root index.json); then Owner installs from market on Windows/macOS/fnOS to verify real browser UI/macOS multi-device; Lead handles mac<->fnOS install/hub steps. Do not modify r5 package bytes without re-review.",
  blockers: [
    "No PM blockers to handoff; Lead publish action pending (Owner authorized)",
    "Real browser GUI, real macOS, real Windows/fnOS/macOS multi-device market install are post-publish Owner verification conditions; not yet verified by PM and must not be claimed verified",
    "Non-blocking v5 OBS: read-only 0444 files deferred forever by r+ occupancy probe; deferred/occupied UI note absent; logicalPath=null rejects not logged; docs merged wording; future improvements post-test.1",
  ],
  blocks: ["真实安装/启用/真实 GitHub/token/live 未放行", "E1/归档/空白恢复/完整 F 矩阵/Phase 2 不做"],
  updated: "2026-12-29T23:28:46+08:00",
};
const DAILY_STATUS = {
  title: "日常模式（PRW 并列独立用户模式）",
  stage: "accepted-pending-restart",
  percent: 95,
  current: "Final acceptance PASS for V1–V5: PM implemented; Review plan 91.9 PASS and artifact 92.2 PASS; WH independently verified; Lead literal npm test and node --test both exit 0 with 120/120. V6 official set_bundle returned application=restart-required (unmanaged-plugin); linked plugin needs a DSH restart for full live effect.",
  next: "User restarts DSH, then opens a new session and selects 日常模式; live GUI/current-process full behavior after restart remains unobserved. No business-code fix is pending.",
  blockers: [{ code: "RESTART_REQUIRED", message: "dsh-pjw is a linked/unmanaged profile plugin; official set_bundle returned application=restart-required. Restart DSH to load the updated Host/Client code and confirm 日常模式 in the new-session selector.", evidence: "verify/v6-set-bundle.json" }],
  blocks: [{ id: "roundtable", state: "done", percent: 100, owner: "Lead" }],
  updated: "2026-12-27T23:25:00+08:00",
};
const EXAM_STATUS = {
  title: "全媒体运营师考试系统 v10（严格按原卷 PDF 事件流重建图片顺序）",
  stage: "v10-plan-review",
  percent: 5,
  current: "v10：PLAN-IMPL-v10 已写入，送 Review 方案门",
  next: "Review 方案门 PASS → 实施 apply_p5_layout_v10.py + ground-truth",
  blocks: [], blockers: [], updated: "2026-12-30T08:13:00+08:00",
};

test("stage display consumes Host stageLabel only: no second mapping table, no keyword hints, no original folds", () => {
  // 0.6.0: the client embeds no stage map and no keyword "translation" heuristics; removed helpers stay removed.
  for (const k of ["isMostlyEnglish", "friendlyStage", "stageDisplay", "keywordHints", "keywordHintForText", "STAGE_LABELS", "STAGE_UNKNOWN_EN", "KEYWORD_HINT_PREFIX", "renderRawDetails"]) {
    assert.equal(T[k], undefined, "removed helper is not exported: " + k);
  }
  for (const bad of ["查看英文原文", "原文 ▸", "中文提示（据关键词生成", "英文阶段代码（原文见折叠）", "未识别到已知关键词"]) assert.equal(SOURCE.includes(bad), false, "removed UI copy absent: " + bad);
  assert.equal(SOURCE.includes("function keywordHints"), false);
  assert.equal(SOURCE.includes("function renderRawDetails"), false);
  // Host status.stageLabel {zh,en} drives the display; Chinese keeps the original wording, en uses the table label.
  assert.equal(T.stageTextOf({ stage: "方案评审中", stageLabel: { zh: "方案评审中", en: "Plan review" } }, "zh").label, "方案评审中");
  assert.equal(T.stageTextOf({ stage: "方案评审中", stageLabel: { zh: "方案评审中", en: "Plan review" } }, "en").label, "Plan review");
  assert.equal(T.stageTextOf({ stage: "plan_review", stageLabel: { zh: "方案门审查", en: "Plan review" } }, "zh").label, "方案门审查");
  // missing stageLabel -> original stage verbatim; unknown values never get a placeholder or invented translation
  assert.equal(T.stageTextOf({ stage: "build" }, "zh").label, "build");
  assert.equal(T.stageTextOf({ stage: "build" }, "en").label, "build");
  assert.equal(T.stageTextOf({ stage: "" }, "zh").label, "—");
  assert.equal(T.stageTextOf({}, "en").label, "—");
});

test("project page: stage uses Host stageLabel per UI language (zh keeps 方案评审中, en shows Plan review); legacy slug mapped by Host", () => {
  const m = projectModel({ stage: "方案评审中", stageLabel: { zh: "方案评审中", en: "Plan review" }, percent: 50 });
  const zh = text(T.renderProjectPage(m));
  assert.ok(zh.includes("阶段：方案评审中"), zh.slice(0, 300));
  assert.ok(!zh.includes("方案评审中（"), "no invented fold text");
  const enModel = { ...m, lang: "en" };
  const en = text(T.renderProjectPage(enModel));
  assert.ok(en.includes("Stage: Plan review"), en.slice(0, 300));
  assert.ok(en.includes("Stage: Plan review") && en.includes("Work breakdown & progress") && en.includes("Plan detail 50%"), en.slice(0, 400));
  // Host maps a legacy slug to {zh: table zh, en: table en}; client just displays it.
  const slug = text(T.renderProjectPage({ ...m, status: { ...m.status, stage: "wh-verify", stageLabel: { zh: "WH 独立验证", en: "WH verification" } } }));
  assert.ok(slug.includes("阶段：WH 独立验证"));
  const slugEn = text(T.renderProjectPage({ ...m, lang: "en", status: { ...m.status, stage: "wh-verify", stageLabel: { zh: "WH 独立验证", en: "WH verification" } } }));
  assert.ok(slugEn.includes("Stage: WH verification") && !slugEn.includes("WH 独立验证"), "en UI uses en stageLabel");
  // missing stageLabel -> original stage raw, shown as-is (no fold)
  const raw = text(T.renderProjectPage(projectModel({ stage: "build" }, NO_VIEW)));
  assert.ok(raw.includes("阶段：build"));
  assert.equal(byAttr(T.renderProjectPage(projectModel({ stage: "build" }, NO_VIEW)), "data-prw-original").length, 0, "no original-fold nodes anywhere");
});

const PUBLISHED_STAGE = "PUBLISHED (r7) — dsh-sync-preview@0.1.0-test.1 on npm (dist-tag test; latest=0.0.0-stage placeholder) + GitHub c27g58byzd-dev/dsh-sync 73 files; awaiting Owner real-device install/verification";

test("published / long English stage: shown verbatim (Host stageLabel raw), never truncated or folded, no fake translation", () => {
  const label = { zh: PUBLISHED_STAGE, en: PUBLISHED_STAGE };
  for (const lang of ["zh", "en"]) {
    const tree = T.renderProjectPage({ ...projectModel({ stage: PUBLISHED_STAGE, stageLabel: label, percent: 100 }, NO_VIEW), lang });
    const stageNodes = byAttr(tree, "data-prw-friendly-stage", "true");
    assert.ok(stageNodes.length > 0);
    for (const node of stageNodes) {
      assert.ok(text(node).includes(PUBLISHED_STAGE), "full stage text visible in " + lang);
      assert.ok(!text(node).includes("原文见折叠") && !text(node).includes("查看英文原文"));
    }
    assert.equal(byAttr(tree, "data-prw-original").length, 0, "no fold details for stage");
  }
});

test("hero: English current/next are shown verbatim in full (no keyword hint, no folded original)", () => {
  const status = { ...DAILY_STATUS, stageLabel: { zh: "accepted-pending-restart", en: "accepted-pending-restart" } };
  const tree = T.renderProjectPage(projectModel(status));
  const t = text(tree);
  assert.ok(t.includes("当前：" + DAILY_STATUS.current), "current shown verbatim in full");
  assert.ok(t.includes("下一步：" + DAILY_STATUS.next), "next shown verbatim in full");
  assert.ok(!t.includes("中文提示（据关键词生成，非逐句翻译）") && !t.includes("查看英文原文") && !t.includes("原文 ▸"));
  assert.equal(byAttr(tree, "data-prw-original").length, 0, "no raw-original folds");
  // EN UI: free text stays as written (never translated), labels are English
  const en = text(T.renderProjectPage({ ...projectModel(status), lang: "en" }));
  assert.ok(en.includes("Current: " + DAILY_STATUS.current) && en.includes("Next: " + DAILY_STATUS.next));
  assert.ok(en.includes("Stage: accepted-pending-restart"));
});

test("none overview + blocks view: total reported, verbatim current/next, localized block state with raw code retained", () => {
  const status = { ...DAILY_STATUS, stageLabel: { zh: "已验收 · 待重启", en: "Accepted · pending restart" } };
  const overview = T.renderProjectPage(projectModel(status, NO_VIEW));
  const ot = text(overview);
  assert.ok(ot.includes("总进度（任务上报）：95%"), ot.slice(0, 400));
  assert.ok(ot.includes("任务状态概览"), "short status overview title preserved");
  assert.ok(ot.includes("当前：" + DAILY_STATUS.current) && ot.includes("下一步：" + DAILY_STATUS.next));
  assert.equal(byAttr(overview, "data-prw-original").length, 0);
  const blocksView = { schemaVersion: 1, kind: "blocks", source: "status.blocks", fixedThreePhases: false, legacy: true, items: [], planPercent: null, statusPercent: 42, consistency: null, warnings: [], degraded: false, blocks: [{ id: "A", title: "任务块甲", state: "running", percent: 42, owner: "Lead", note: "等待评审" }, "真实安装/启用未放行"] };
  const bt = text(T.renderProjectPage(projectModel({ title: "旧项目", stage: "构建中", percent: 42 }, blocksView)));
  for (const k of ["任务块甲", "进行中 · running", "42%", "负责人 Lead", "等待评审", "真实安装/启用未放行", "旧项目未提供 execution-plan.json：仅显示任务块（无步骤明细）。"]) assert.ok(bt.includes(k), "blocks shows " + k);
  const btEn = text(T.renderProjectPage({ ...projectModel({ title: "Legacy", stage: "构建中", percent: 42 }, blocksView), lang: "en" }));
  assert.ok(btEn.includes("In progress · running") && btEn.includes("Owner: Lead"));
});

test("dsh同步 real shape: long English stage/current/next/blockers rendered verbatim, all blockers visible, no crash", () => {
  const tree = T.renderProjectPage(projectModel(DSH_SYNC_STATUS));
  const t = text(tree);
  assert.ok(t.includes("阶段：" + DSH_SYNC_STATUS.stage), "unknown long stage verbatim");
  assert.ok(t.includes("有 3 项阻塞 / 等待依赖"), "all three string blockers are counted");
  const blockers = byAttr(tree, "data-prw-blocker", "true");
  assert.equal(blockers.length, 3);
  for (let i = 0; i < 3; i++) {
    assert.ok(text(blockers[i]).includes("阻塞：" + DSH_SYNC_STATUS.blockers[i]), "blocker " + i + " shown verbatim in full");
  }
  assert.equal(byAttr(tree, "data-prw-original").length, 0, "no folded originals");
  assert.ok(t.includes("当前：" + DSH_SYNC_STATUS.current) && t.includes("下一步：" + DSH_SYNC_STATUS.next));
});

test("daily-mode real shape: object blocker {code,message,evidence} shown verbatim with code + evidence (no fold, no keyword prefix)", () => {
  const tree = T.renderProjectPage(projectModel(DAILY_STATUS));
  const t = text(tree);
  assert.ok(t.includes("有 1 项阻塞 / 等待依赖"), "object blocker is counted, not silently dropped");
  const blockers = byAttr(tree, "data-prw-blocker", "true");
  assert.equal(blockers.length, 1);
  const bt = text(blockers[0]);
  assert.ok(bt.includes("阻塞：" + DAILY_STATUS.blockers[0].message), bt);
  assert.ok(bt.includes("RESTART_REQUIRED"), "code preserved");
  assert.ok(bt.includes("需要重启 DSH 后生效"), "code hint kept (no keyword prefix)");
  assert.ok(bt.includes("证据：verify/v6-set-bundle.json"), "evidence preserved verbatim");
  assert.ok(!bt.includes("中文提示（据关键词生成）"));
  assert.equal(byAttr(blockers[0], "data-prw-original").length, 0, "no folded original");
  const items = T.normalizeBlockers([
    { text: "文本字段" }, { title: "标题字段" }, { label: "标签字段" }, { description: "描述字段" },
    { code: "RESTART_REQUIRED", evidence: "verify/e.json" },
  ]);
  assert.equal(items.length, 5, "all supported object blocker fields keep their entry");
  assert.ok(items[4].main.includes("需要重启 DSH 后生效") && items[4].main.includes("RESTART_REQUIRED"));
  assert.ok(items[4].main.includes("证据：verify/e.json"));
  assert.equal(items[4].rawBlock, "");
  assert.equal(items[4].showRaw, false);
  // English UI: code hint localized, message/code/evidence text itself stays as written
  const enItems = T.normalizeBlockers([{ code: "RESTART_REQUIRED", message: "Restart DSH to load", evidence: "verify/e.json" }], "en");
  assert.ok(enItems[0].main.includes("Restart DSH to take effect") && enItems[0].main.includes("code: RESTART_REQUIRED") && enItems[0].main.includes("evidence: verify/e.json"));
});

test("考试 v10 real shape: mixed Chinese/English current/next stay verbatim; stage is Host-provided (no fabricated translation)", () => {
  const status = { ...EXAM_STATUS, stageLabel: { zh: "v10 方案评审中", en: "v10 方案评审中" } };
  const tree = T.renderProjectPage(projectModel(status));
  const t = text(tree);
  assert.ok(t.includes("阶段：v10 方案评审中"));
  assert.ok(t.includes("当前：" + EXAM_STATUS.current), "mixed current shown verbatim");
  assert.ok(t.includes("下一步：" + EXAM_STATUS.next), "mixed next shown verbatim");
  assert.ok(!t.includes("中文提示（据关键词生成，非逐句翻译）"), "no keyword hint");
  assert.equal(byAttr(tree, "data-prw-original").length, 0);
  // without stageLabel the original stage text is shown as-is (client never maps it itself)
  const raw = text(T.renderProjectPage(projectModel(EXAM_STATUS)));
  assert.ok(raw.includes("阶段：v10-plan-review"), raw.slice(0, 200));
  assert.ok(!raw.includes("v10 方案评审中"), "client does not fabricate a stage mapping");
});

test("normal Chinese task unchanged; short English token shown raw; long English free text verbatim without hint/fold", () => {
  const status = {
    title: "正常中文任务", stage: "构建中", percent: 50,
    current: "正在编写测试与文档", next: "等待用户确认后进行发布",
    blockers: ["等待审批"], risks: "文件权限", needsDecision: "确认是否继续",
  };
  const tree = T.renderProjectPage(projectModel(status));
  const t = text(tree);
  for (const k of ["阶段：构建中", "当前：正在编写测试与文档", "下一步：等待用户确认后进行发布", "阻塞：等待审批", "需要你决定：确认是否继续", "留意：文件权限"]) assert.ok(t.includes(k), "normal Chinese shows " + k);
  assert.ok(!t.includes("中文提示（据关键词生成，非逐句翻译）"));
  assert.equal(byAttr(tree, "data-prw-original").length, 0);
  const shortEn = T.renderProjectPage(projectModel({ current: "PASS" }));
  assert.ok(text(shortEn).includes("当前：PASS"));
  const longEn = "This is a long English sentence without any recognized term here.";
  const noKeyword = T.renderProjectPage(projectModel({ current: longEn, next: "Review pending on the Owner" }));
  assert.ok(text(noKeyword).includes("当前：" + longEn));
  assert.ok(text(noKeyword).includes("下一步：Review pending on the Owner"));
  assert.equal(byAttr(noKeyword, "data-prw-original").length, 0);
  assert.ok(!text(noKeyword).includes("中文提示") && !text(noKeyword).includes("查看英文原文"));
});

test("asTextList keeps legacy text→title priority and preserves risks evidence; friendlyBlockState localizes state with raw code retained", () => {
  assert.deepEqual(T.asTextList([{ text: "旧文本", message: "新消息", title: "旧标题" }]), ["旧文本"]);
  assert.deepEqual(T.asTextList([{ title: "旧标题", message: "新消息" }]), ["旧标题"]);
  assert.deepEqual(T.asTextList([{ message: "新消息" }]), ["新消息"]);
  assert.deepEqual(T.asTextList([{ label: "标签" }]), ["标签"]);
  assert.deepEqual(T.asTextList([{ description: "描述" }]), ["描述"]);
  assert.deepEqual(T.asTextList([{ code: "CODE" }]), ["CODE"]);
  assert.deepEqual(T.asTextList([{ evidence: "verify/a.json" }]), ["verify/a.json"]);
  assert.deepEqual(T.asTextList([{ text: "有文本", description: "描述兜底" }]), ["有文本"]);
  assert.equal(T.asTextList([{}], true)[0].text, "（未命名条目）", "empty object gets the unnamed fallback in object-preserving mode");
  assert.deepEqual(T.asTextList([{}, ""]), [], "plain mode drops empty text");
  assert.deepEqual(T.asTextList([], false), []);
  const kept = T.asTextList([{ text: "风险乙", evidence: { kind: "file", scope: "task", path: "PLAN.md" } }], true);
  assert.equal(kept[0].text, "风险乙");
  assert.equal(kept[0].evidence.path, "PLAN.md");
  const keptNew = T.asTextList([{ message: "新消息", evidence: "e" }], true);
  assert.equal(keptNew[0].text, "新消息");
  assert.equal(keptNew[0].evidence, "e");
  assert.equal(T.friendlyBlockState("running"), "进行中 · running");
  assert.equal(T.friendlyBlockState("done"), "已完成 · done");
  assert.equal(T.friendlyBlockState("custom-state"), "custom-state");
  assert.equal(T.friendlyBlockState(""), "—");
  assert.equal(T.friendlyBlockState("running", "en"), "In progress · running");
  assert.equal(T.friendlyBlockState("blocked", "en"), "Blocked · blocked");
});

test("cordis.patch.yml PRW preset description is Chinese and the whole file parses with the real YAML parser; package description is Chinese with retained terms", () => {
  const yamlText = fs.readFileSync(path.join(REPO, "cordis.patch.yml"), "utf8");
  const expected = "PRW：唯一面向用户的 PRW 模式；PM/Review/WH 等内部角色由 PRW 角色运行时装配，子代理仍为 DSH 托管的本地子代理。";
  const m = /^        description: "(PRW：[^"\n]*)"$/m.exec(yamlText);
  assert.ok(m, "PRW preset description is a double-quoted YAML scalar on the preset config line");
  assert.equal(JSON.parse('"' + m[1] + '"'), expected);
  assert.match(expected, /[\u4e00-\u9fff]/);
  assert.ok(/^    - id: preset-prw-lead$/m.test(yamlText));
  const candidates = [];
  const dshHome = process.env.DSH_HOME || path.join(os.homedir(), ".dsh");
  // The active profile carries the YAML dependency; on fnOS it is `fnos`, while the historical desktop profile may be absent/empty.
  candidates.push(
    path.join(dshHome, "profiles", process.env.DSH_PROFILE || "desktop"),
    path.join(dshHome, "profiles", "fnos"),
    path.join(dshHome, "profiles", "desktop"),
    path.join(os.homedir(), ".dsh", "profiles", "desktop"),
    process.cwd(),
  );
  let yaml = null; let resolved = "";
  for (const base of candidates) {
    try { const req = createRequire(path.join(base, "package.json")); const mod = req("yaml"); if (mod && typeof mod.parse === "function") { yaml = mod; resolved = req.resolve("yaml"); break; } } catch { /* try next */ }
  }
  assert.ok(yaml, "real YAML parser 'yaml' must be resolvable from the DSH profile (not a silent skip); candidates=" + candidates.join("; "));
  const doc = yaml.parse(yamlText);
  const entries = (Array.isArray(doc) ? doc : [doc]).flatMap((x) => x && Array.isArray(x.insert) ? x.insert : []);
  const prw = entries.find((x) => x && x.id === "preset-prw-lead");
  assert.ok(prw && prw.config, "preset-prw-lead parsed from " + resolved);
  assert.equal(prw.config.description, expected);
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO, "package.json"), "utf8"));
  assert.equal(pkg.version, "0.6.0", "version is 0.6.0 after the docs/version sync (readability code unchanged)");
  assert.match(pkg.description, /[\u4e00-\u9fff]/, "package description is Chinese");
  assert.ok(pkg.description.includes("把关流程") && pkg.description.includes("daily-mode"), "existing metadata terms kept for compatibility");
  assert.ok(SOURCE.includes("总进度（任务上报）") && SOURCE.includes("以插件宿主返回为准") && SOURCE.includes("允许模型列表（allowedModels）"), "client UI copy uses the Chinese labels with technical context");
  // 2027-01-01 0.6.0 docs: README/PREVIEW say 0.6.0 is published on npm latest/beta (2027-01-01) with no GitHub release; 0.5.1 is previous history (no old latest=0.3.0 current wording)
  const readme = fs.readFileSync(path.join(REPO, "README.md"), "utf8");
  const preview = fs.readFileSync(path.join(REPO, "PREVIEW.md"), "utf8");
  const previewCurrent = preview.slice(0, preview.indexOf("## 历史："));
  const readmeTop = readme.split(/\r?\n/).find((l) => l.startsWith("> **版本区分**")) || "";
  assert.ok(readmeTop.includes("0.6.0 已发布 npm latest 与 beta（2027-01-01）") && readmeTop.includes("0.4.0-preview.3 从未发布"), "README top states 0.6.0 is published on npm latest/beta and preview.3 stays never-published history");
  assert.ok(readmeTop.includes("0.5.1") && readmeTop.includes("已发布") && readmeTop.includes("0.3.0 是旧 latest 历史") && readmeTop.includes("不需要 `@beta`"), "README top states 0.5.1 is the published latest+beta version and that @beta is not required for it");
  assert.ok(!readmeTop.includes("开发中") && !readmeTop.includes("尚未发布 npm"), "README top no longer says 0.6.0 is in development/unpublished");
  assert.ok(!readmeTop.includes("latest 仍为 0.3.0") && !readmeTop.includes("@latest 仍为 0.3.0") && !readmeTop.includes("@beta 才是"), "README top keeps no old latest=0.3.0 current wording");
  assert.ok(previewCurrent.includes("0.6.0 已发布于 npm latest 与 beta（2027-01-01）") && previewCurrent.includes("未发布 GitHub release") && previewCurrent.includes("0.5.1 已发布于 npm latest 与 beta") && previewCurrent.includes("无需 `@beta`") && previewCurrent.includes("registry.npmmirror.com") && previewCurrent.includes("dsh-prw-0.6.0.tgz") && previewCurrent.includes("dsh-prw-0.5.1.tgz"), "PREVIEW current states 0.6.0 published status, 0.5.1 history and the no-proxy install path");
  assert.ok(!previewCurrent.includes("0.6.0 开发中") && !previewCurrent.includes("0.6.0 尚未发布"), "PREVIEW current no longer says 0.6.0 is in development/unpublished");
  assert.ok(!previewCurrent.includes("latest 仍为 0.3.0") && !previewCurrent.includes("@beta 才是"), "PREVIEW current keeps no old latest=0.3.0 current wording");
  for (const loc of ["zh", "en"]) {
    const meta = JSON.parse(fs.readFileSync(path.join(REPO, "locale", loc + ".json"), "utf8")).meta;
    assert.ok(meta.description.includes("daily-mode"), "locale/" + loc + " description keeps daily-mode");
    assert.ok(!meta.description.includes("0.5.0") && !meta.description.includes("0.5.1") && !meta.description.includes("0.6.0") && !meta.description.includes("已发布于") && !meta.description.includes("published to npm"), "locale/" + loc + " description drops old status wording");
    assert.ok(!meta.description.includes("latest 仍为 0.3.0") && !meta.description.includes("latest remains 0.3.0"), "locale/" + loc + " description drops latest=0.3.0");
    const zhHan = loc === "zh" ? (meta.description.match(/[\u4e00-\u9fff]/g) || []).length : 0;
    if (loc === "zh") assert.ok(zhHan >= 100 && zhHan <= 200, "zh description Han char count 100-200");
    if (loc === "en") assert.ok(meta.description.length < 700, "en description length < 700");
  }
});
