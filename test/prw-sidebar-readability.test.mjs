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

test("isMostlyEnglish/isEnglishStageCode: mixed Chinese technical text stays untouched, short stage codes are detected independently", () => {
  assert.equal(T.isMostlyEnglish(DSH_SYNC_STATUS.current), true);
  assert.equal(T.isMostlyEnglish(DSH_SYNC_STATUS.next), true);
  assert.equal(T.isMostlyEnglish(DAILY_STATUS.current), true);
  assert.equal(T.isMostlyEnglish(DAILY_STATUS.next), true);
  assert.equal(T.isMostlyEnglish(DAILY_STATUS.blockers[0].message), true);
  assert.equal(T.isMostlyEnglish(EXAM_STATUS.current), false, "v10 mixed Chinese/English current is not mostly English");
  assert.equal(T.isMostlyEnglish(EXAM_STATUS.next), false, "exam v10 next is mixed Chinese/English");
  assert.equal(T.isMostlyEnglish("两道门通过 + WH 独立验证完成，待 Lead 验收"), false);
  assert.equal(T.isMostlyEnglish("PASS"), false, "short token is not a long English sentence");
  assert.equal(T.isMostlyEnglish(""), false);
  assert.equal(T.isMostlyEnglish("abcdefghijkl", { minAsciiLetters: 5, minRatio: 0.5 }), true, "thresholds are tunable");
  assert.equal(T.isMostlyEnglish("abcdefghijkl", { minAsciiLetters: 50 }), false);
  for (const code of ["build", "staging", "review", "preview-0.4.0-preview.2-published-gui-check"]) assert.equal(T.isEnglishStageCode(code), true, code);
  for (const code of ["阶段 2 进行中", "构建中", "v10：PLAN", "", "12345"]) assert.equal(T.isEnglishStageCode(code), false, code);
});

test("friendlyStage/stageDisplay: required mappings, unknown English placeholder + raw details, mixed Chinese unchanged", () => {
  const cases = [
    ["done", "已完成"],
    ["closed", "已关闭"],
    ["prw", "PRW 进行中"],
    ["accepted-pending-restart", "已验收 · 待重启"],
    ["demo-review", "Demo 评审中"],
    ["v10-plan-review", "v10 方案评审中"],
    ["v7-plan-review", "v7 方案评审中"],
    ["delivered-lead-accepted", "已交付 · Lead 已验收"],
    ["delivered-lead-accepted-with-residual", "已交付 · Lead 已验收（有遗留项）"],
    ["p2b-lead-accepted-awaiting-publish-decision", "P2-B 已验收 · 待发布确认"],
  ];
  for (const [raw, expected] of cases) {
    assert.equal(T.friendlyStage(raw, 50), expected, raw);
    const d = T.stageDisplay(raw, 50);
    assert.equal(d.label, expected);
    assert.equal(d.showRaw, false, "short known stage does not need a folded original: " + raw);
  }
  const minimal = T.stageDisplay(DSH_SYNC_STATUS.stage, 100);
  assert.equal(minimal.label, "最小实用版（第 7 轮已冻结）");
  assert.equal(minimal.showRaw, true);
  for (const code of ["build", "staging", "preview-0.4.0-preview.2-published-gui-check"]) {
    assert.equal(T.friendlyStage(code, 10), T.STAGE_UNKNOWN_EN, code);
    const d = T.stageDisplay(code, 10);
    assert.equal(d.label, "英文阶段代码（原文见折叠）");
    assert.equal(d.showRaw, true, code + " raw must be folded, not invented");
    assert.equal(d.raw, code);
  }
  for (const raw of ["阶段 2 进行中", "两道门通过 + WH 独立验证完成，待 Lead 验收"]) {
    assert.equal(T.friendlyStage(raw, 50), raw);
    assert.equal(T.stageDisplay(raw, 50).showRaw, false);
  }
  assert.equal(T.friendlyStage("", 50), "—");
  assert.equal(T.friendlyStage(null, 50), "—");
});

const PUBLISHED_STAGE = "PUBLISHED (r7) — dsh-sync-preview@0.1.0-test.1 on npm (dist-tag test; latest=0.0.0-stage placeholder) + GitHub c27g58byzd-dev/dsh-sync 73 files; awaiting Owner real-device install/verification";

test("PM-43 published stage with em dash: English stage is detected, labeled in Chinese, and raw is shown only folded", () => {
  assert.equal(T.isEnglishStageCode(PUBLISHED_STAGE), true, "em dash must not hide an English stage code");
  assert.equal(T.friendlyStage(PUBLISHED_STAGE, 100), "已发布（详情见原文）");
  const d = T.stageDisplay(PUBLISHED_STAGE, 100);
  assert.equal(d.label, "已发布（详情见原文）");
  assert.equal(d.raw, PUBLISHED_STAGE);
  assert.equal(d.showRaw, true, "published stage raw details must be available folded");
  const tree = T.renderProjectPage(projectModel({ stage: PUBLISHED_STAGE, percent: 100 }, NO_VIEW));
  const stageLabels = byAttr(tree, "data-prw-friendly-stage", "true");
  assert.ok(stageLabels.length > 0, "stage label node exists");
  for (const labelNode of stageLabels) {
    assert.equal(text(labelNode), "阶段：已发布（详情见原文）");
    assert.ok(!/PUBLISHED|dsh-sync-preview|npm|GitHub/.test(text(labelNode)), "visible stage label must not contain the English raw text");
  }
  const folded = byAttr(tree, "data-prw-original", "stage-overview")[0];
  assert.ok(folded, "published stage raw details exist");
  assert.notEqual(folded.props.open, true, "published stage raw is collapsed by default");
  assert.ok(text(folded).includes(PUBLISHED_STAGE), "full English raw is preserved in the fold");
});

test("PM-43 typographic non-ASCII punctuation still counts as English stage, without dropping CJK letters", () => {
  for (const raw of [
    "accepted — pending",
    "review – pending",
    "owner’s “final” check…",
    "preview… awaiting install",
  ]) {
    assert.equal(T.isEnglishStageCode(raw), true, raw);
    assert.notEqual(T.friendlyStage(raw, 50), raw, "unknown English stage uses the English placeholder, not raw: " + raw);
    const d = T.stageDisplay(raw, 50);
    assert.equal(d.label, T.STAGE_UNKNOWN_EN, raw);
    assert.equal(d.showRaw, true, raw);
    assert.equal(d.raw, raw);
  }
  for (const raw of ["accepted — 待定", "已发布 — pending", "PUBLISHED（r7）— 中文", "v10 — 方案评审"]) {
    assert.equal(T.isEnglishStageCode(raw), false, "CJK letters remain excluded: " + raw);
    assert.equal(T.friendlyStage(raw, 50), raw, "mixed stage stays verbatim: " + raw);
    assert.equal(T.stageDisplay(raw, 50).showRaw, false, "mixed stage is not folded: " + raw);
  }
  assert.equal(T.friendlyStage("v10-plan-review", 50), "v10 方案评审中");
  assert.equal(T.stageDisplay("v10-plan-review", 50).showRaw, false);
  assert.equal(T.friendlyStage("构建中", 50), "构建中");
  assert.equal(T.stageDisplay("构建中", 50).showRaw, false);
});

test("keyword hints: coverage, negation handling, and no false pending/blocker claims", () => {
  const all = T.keywordHints("Restart DSH after publish; review plan gate and artifact audit; test and install; Owner approved; pass");
  for (const k of ["需要重启 DSH 后验证", "发布/交付", "Review 审查", "方案门", "产物审计", "测试", "安装/实机验证", "等待用户确认/操作", "已通过"]) assert.ok(all.includes(k), k + " in " + JSON.stringify(all));
  const neg = T.keywordHints("not yet verified by PM and must not be claimed verified; not approved");
  assert.ok(neg.includes("尚未验证"));
  assert.ok(!neg.includes("已验证"));
  assert.ok(neg.includes("尚未通过"));
  assert.ok(!neg.includes("已通过"));
  const noFalse = T.keywordHints("No PM blockers to handoff; Lead publish action pending (Owner authorized)");
  assert.ok(noFalse.includes("发布/交付") && noFalse.includes("等待用户确认/操作"), JSON.stringify(noFalse));
  assert.ok(!noFalse.includes("阻塞") && !noFalse.includes("待处理"), JSON.stringify(noFalse));
  const hint = T.keywordHintForText("This is a long English sentence without any recognized term here.");
  assert.equal(hint, "中文提示（据关键词生成，非逐句翻译）：未识别到已知关键词，请展开查看英文原文", "no fabricated translation when no keyword matches");
});

test("hero: English current/next show labelled keyword hints and default-collapsed full originals", () => {
  const tree = T.renderProjectPage(projectModel(DAILY_STATUS));
  const t = text(tree);
  assert.ok(t.includes("阶段：已验收 · 待重启"), t.slice(0, 400));
  assert.ok(t.includes("当前：中文提示（据关键词生成，非逐句翻译）"), "current uses the labelled keyword hint");
  assert.ok(t.includes("下一步：中文提示（据关键词生成，非逐句翻译）"), "next uses the labelled keyword hint");
  for (const k of ["已通过", "Review 审查", "测试", "需要重启 DSH 后验证", "等待用户确认/操作"]) assert.ok(t.includes(k), "hint keyword " + k);
  const cur = byAttr(tree, "data-prw-original", "current")[0];
  const next = byAttr(tree, "data-prw-original", "next")[0];
  assert.ok(cur && next, "raw details for current and next exist");
  assert.notEqual(cur.props.open, true, "current original is collapsed by default");
  assert.notEqual(next.props.open, true, "next original is collapsed by default");
  assert.ok(text(cur).includes(DAILY_STATUS.current), "current original is preserved in full");
  assert.ok(text(next).includes(DAILY_STATUS.next), "next original is preserved in full");
  assert.ok(text(cur).includes("查看英文原文 ▸"));
});

test("none overview + blocks view: readable stage/current/next applied; blocks state localized with raw code retained", () => {
  const overview = T.renderProjectPage(projectModel(DAILY_STATUS, NO_VIEW));
  const ot = text(overview);
  assert.ok(ot.includes("总进度（任务上报）：95%"), ot.slice(0, 400));
  assert.ok(ot.includes("未提供可读工作拆分"), "status overview note preserved");
  assert.ok(ot.includes("当前：中文提示（据关键词生成，非逐句翻译）") && ot.includes("下一步：中文提示（据关键词生成，非逐句翻译）"));
  const oc = byAttr(overview, "data-prw-original", "current-overview")[0];
  const on = byAttr(overview, "data-prw-original", "next-overview")[0];
  assert.ok(oc && on && oc.props.open !== true && on.props.open !== true);
  assert.ok(text(oc).includes(DAILY_STATUS.current) && text(on).includes(DAILY_STATUS.next));
  const shortStage = T.renderProjectPage(projectModel({ stage: "build", percent: 10 }, NO_VIEW));
  assert.ok(text(shortStage).includes("阶段：英文阶段代码（原文见折叠）"));
  const sd = byAttr(shortStage, "data-prw-original", "stage-overview")[0];
  assert.ok(sd && sd.props.open !== true && text(sd).includes("build"), "short unknown stage raw is folded");
  const blocksView = { schemaVersion: 1, kind: "blocks", source: "status.blocks", fixedThreePhases: false, legacy: true, items: [], planPercent: null, statusPercent: 42, consistency: null, warnings: [], degraded: false, blocks: [{ id: "A", title: "任务块甲", state: "running", percent: 42, owner: "Lead", note: "等待评审" }, "真实安装/启用未放行"] };
  const bt = text(T.renderProjectPage(projectModel({ title: "旧项目", stage: "构建中", percent: 42 }, blocksView)));
  for (const k of ["任务块甲", "进行中（running）", "42%", "负责人 Lead", "等待评审", "真实安装/启用未放行", "旧项目未提供 execution-plan.json：仅显示任务块（无步骤明细）。"]) assert.ok(bt.includes(k), "blocks shows " + k);
});

test("dsh同步 real shape: long English stage/current/next/blockers all readable, originals folded, no crash", () => {
  const tree = T.renderProjectPage(projectModel(DSH_SYNC_STATUS));
  const t = text(tree);
  assert.ok(t.includes("阶段：最小实用版（第 7 轮已冻结）"));
  const stageRaw = byAttr(tree, "data-prw-original", "stage")[0];
  assert.ok(stageRaw && stageRaw.props.open !== true && text(stageRaw).includes(DSH_SYNC_STATUS.stage), "full long stage preserved folded");
  assert.ok(t.includes("有 3 项阻塞 / 等待依赖"), "all three string blockers are counted");
  const blockers = byAttr(tree, "data-prw-blocker", "true");
  assert.equal(blockers.length, 3);
  for (let i = 0; i < 3; i++) {
    const b = blockers[i];
    assert.ok(text(b).includes("阻塞：中文提示（据关键词生成，非逐句翻译）"), "blocker " + i + " has labelled keyword hint");
    const det = byAttr(b, "data-prw-original", "blocker-" + i)[0];
    assert.ok(det && det.props.open !== true, "blocker " + i + " original folded by default");
    assert.ok(text(det).includes(DSH_SYNC_STATUS.blockers[i]), "blocker " + i + " full original preserved");
  }
  assert.ok(text(blockers[0]).includes("发布/交付") && text(blockers[0]).includes("等待用户确认/操作"));
  assert.ok(text(blockers[1]).includes("安装/实机验证") && text(blockers[1]).includes("尚未验证"));
  assert.ok(text(blockers[2]).includes("测试"));
});

test("daily-mode real shape: object blocker {code,message,evidence} is displayed with RESTART_REQUIRED hint + folded original/evidence", () => {
  const tree = T.renderProjectPage(projectModel(DAILY_STATUS));
  const t = text(tree);
  assert.ok(t.includes("有 1 项阻塞 / 等待依赖"), "object blocker is counted, not silently dropped");
  const blockers = byAttr(tree, "data-prw-blocker", "true");
  assert.equal(blockers.length, 1);
  const bt = text(blockers[0]);
  assert.ok(bt.includes("阻塞：中文提示（据关键词生成，非逐句翻译）：需要重启 DSH 后生效 · 代码：RESTART_REQUIRED"), bt);
  const det = byAttr(blockers[0], "data-prw-original", "blocker-0")[0];
  assert.ok(det && det.props.open !== true, "object blocker original folded by default");
  assert.ok(text(det).includes(DAILY_STATUS.blockers[0].message), "blocker message preserved");
  assert.ok(text(det).includes("证据：verify/v6-set-bundle.json"), "blocker evidence preserved as plain text");
  const items = T.normalizeBlockers([
    { text: "文本字段" }, { title: "标题字段" }, { label: "标签字段" }, { description: "描述字段" },
    { code: "RESTART_REQUIRED", evidence: "verify/e.json" },
  ]);
  assert.equal(items.length, 5, "all supported object blocker fields keep their entry");
  assert.ok(items[4].main.includes("需要重启 DSH 后生效") && items[4].main.includes("RESTART_REQUIRED"));
  assert.equal(items[4].rawBlock, "证据：verify/e.json");
});

test("考试 v10 real shape: mixed Chinese/English current/next stay verbatim; stage maps without fabricating translation", () => {
  const tree = T.renderProjectPage(projectModel(EXAM_STATUS));
  const t = text(tree);
  assert.ok(t.includes("阶段：v10 方案评审中"));
  assert.ok(t.includes("当前：" + EXAM_STATUS.current), "mixed current shown verbatim");
  assert.ok(t.includes("下一步：" + EXAM_STATUS.next), "mixed next shown verbatim");
  assert.ok(!t.includes("中文提示（据关键词生成，非逐句翻译）"), "no keyword hint for mixed Chinese/English");
  assert.equal(byAttr(tree, "data-prw-original", "current").length, 0);
  assert.equal(byAttr(tree, "data-prw-original", "next").length, 0);
  assert.equal(byAttr(tree, "data-prw-original", "stage").length, 0);
});

test("normal Chinese task is unchanged and has no English hint/fold; short English current is not folded", () => {
  const status = {
    title: "正常中文任务", stage: "构建中", percent: 50,
    current: "正在编写测试与文档", next: "等待用户确认后进行发布",
    blockers: ["等待审批"], risks: "文件权限", needsDecision: "确认是否继续",
  };
  const tree = T.renderProjectPage(projectModel(status));
  const t = text(tree);
  for (const k of ["阶段：构建中", "当前：正在编写测试与文档", "下一步：等待用户确认后进行发布", "阻塞：等待审批", "需要你决定：确认是否继续", "留意：文件权限"]) assert.ok(t.includes(k), "normal Chinese shows " + k);
  assert.ok(!t.includes("中文提示（据关键词生成，非逐句翻译）"), "normal Chinese gets no keyword hint");
  assert.equal(byAttr(tree, "data-prw-original").length, 0, "normal Chinese adds no original-fold details");
  const shortEn = T.renderProjectPage(projectModel({ current: "PASS" }));
  assert.ok(text(shortEn).includes("当前：PASS"));
  assert.equal(byAttr(shortEn, "data-prw-original", "current").length, 0, "short token is displayed raw, not folded");
  const noKeyword = T.renderProjectPage(projectModel({ current: "This is a long English sentence without any recognized term here." }));
  assert.ok(text(noKeyword).includes("中文提示（据关键词生成，非逐句翻译）：未识别到已知关键词，请展开查看英文原文"));
  const d = byAttr(noKeyword, "data-prw-original", "current")[0];
  assert.ok(d && d.props.open !== true && text(d).includes("This is a long English sentence without any recognized term here."));
});

test("asTextList keeps legacy text→title priority, adds fallback fields and preserves risks evidence; friendlyBlockState keeps raw code", () => {
  assert.deepEqual(T.asTextList([{ text: "旧文本", message: "新消息", title: "旧标题" }]), ["旧文本"]);
  assert.deepEqual(T.asTextList([{ title: "旧标题", message: "新消息" }]), ["旧标题"]);
  assert.deepEqual(T.asTextList([{ message: "新消息" }]), ["新消息"]);
  assert.deepEqual(T.asTextList([{ label: "标签" }]), ["标签"]);
  assert.deepEqual(T.asTextList([{ description: "描述" }]), ["描述"]);
  assert.deepEqual(T.asTextList([{ code: "CODE" }]), ["CODE"]);
  assert.deepEqual(T.asTextList([{ evidence: "verify/a.json" }]), ["verify/a.json"]);
  assert.deepEqual(T.asTextList([{ text: "有文本", description: "描述兜底" }]), ["有文本"]);
  const kept = T.asTextList([{ text: "风险乙", evidence: { kind: "file", scope: "task", path: "PLAN.md" } }], true);
  assert.equal(kept[0].text, "风险乙");
  assert.equal(kept[0].evidence.path, "PLAN.md");
  const keptNew = T.asTextList([{ message: "新消息", evidence: "e" }], true);
  assert.equal(keptNew[0].text, "新消息");
  assert.equal(keptNew[0].evidence, "e");
  assert.equal(T.friendlyBlockState("running"), "进行中（running）");
  assert.equal(T.friendlyBlockState("done"), "已完成（done）");
  assert.equal(T.friendlyBlockState("custom-state"), "custom-state");
  assert.equal(T.friendlyBlockState(""), "—");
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
  candidates.push(path.join(dshHome, "profiles", "desktop"), path.join(os.homedir(), ".dsh", "profiles", "desktop"), process.cwd());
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
  assert.equal(pkg.version, "0.5.1", "version is 0.5.1 after the docs/version sync (readability code unchanged)");
  assert.match(pkg.description, /[\u4e00-\u9fff]/, "package description is Chinese");
  assert.ok(pkg.description.includes("把关流程") && pkg.description.includes("daily-mode"), "existing metadata terms kept for compatibility");
  assert.ok(SOURCE.includes("总进度（任务上报）") && SOURCE.includes("以插件宿主返回为准") && SOURCE.includes("允许模型列表（allowedModels）"), "client UI copy uses the Chinese labels with technical context");
  // 2026-12-31 distribution docs: README/PREVIEW/locale current status is 0.5.1 on npm latest+beta (no old latest=0.3.0 current wording)
  const readme = fs.readFileSync(path.join(REPO, "README.md"), "utf8");
  const preview = fs.readFileSync(path.join(REPO, "PREVIEW.md"), "utf8");
  const previewCurrent = preview.slice(0, preview.indexOf("## 历史：0.4.0-preview.3"));
  const readmeTop = readme.split(/\r?\n/).find((l) => l.startsWith("> **版本区分**")) || "";
  assert.ok(readmeTop.includes("已发布于 npm latest 与 beta") && readmeTop.includes("0.3.0 是旧 latest 历史") && readmeTop.includes("不需要 `@beta`"), "README top states the 0.5.1 latest+beta status and that @beta is not required");
  assert.ok(!readmeTop.includes("latest 仍为 0.3.0") && !readmeTop.includes("@latest 仍为 0.3.0") && !readmeTop.includes("@beta 才是"), "README top keeps no old latest=0.3.0 current wording");
  assert.ok(previewCurrent.includes("已发布于 npm latest 与 beta") && previewCurrent.includes("无需 `@beta`") && previewCurrent.includes("registry.npmmirror.com") && previewCurrent.includes("dsh-prw-0.5.1.tgz"), "PREVIEW current states 0.5.1 latest+beta status and the no-proxy install path");
  assert.ok(!previewCurrent.includes("latest 仍为 0.3.0") && !previewCurrent.includes("@beta 才是"), "PREVIEW current keeps no old latest=0.3.0 current wording");
  for (const loc of ["zh", "en"]) {
    const meta = JSON.parse(fs.readFileSync(path.join(REPO, "locale", loc + ".json"), "utf8")).meta;
    assert.ok(meta.description.includes("daily-mode"), "locale/" + loc + " description keeps daily-mode");
    assert.ok(!meta.description.includes("0.5.0") && !meta.description.includes("0.5.1") && !meta.description.includes("已发布于") && !meta.description.includes("published to npm"), "locale/" + loc + " description drops old status wording");
    assert.ok(!meta.description.includes("latest 仍为 0.3.0") && !meta.description.includes("latest remains 0.3.0"), "locale/" + loc + " description drops latest=0.3.0");
    const zhHan = loc === "zh" ? (meta.description.match(/[\u4e00-\u9fff]/g) || []).length : 0;
    if (loc === "zh") assert.ok(zhHan >= 100 && zhHan <= 200, "zh description Han char count 100-200");
    if (loc === "en") assert.ok(meta.description.length < 700, "en description length < 700");
  }
});
