// Sidebar v2 UI tests: pure renderers + helpers loaded from client.js with a fake React (Node, not real GUI).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SOURCE = fs.readFileSync(path.join(HERE, "..", "client.js"), "utf8");
const fakeReact = {
  createElement(type, props, ...children) { const merged = { ...(props ?? {}) }; if (children.length === 1) merged.children = children[0]; else if (children.length > 1) merged.children = children; return { type, props: merged }; },
  useState(initial) { return [typeof initial === "function" ? initial() : initial, () => {}]; },
  useEffect() {}, useCallback(fn) { return fn; }, useRef(initial) { return { current: initial }; },
};
const loaded = [];
globalThis.window = { __ModuleLoader__: { load(def) { loaded.push(def); } } };
await import(new URL("../client.js?v2-ui-test=" + Date.now(), import.meta.url).href);
delete globalThis.window;
const plugin = loaded[0].factory((name) => { if (name === "react") return fakeReact; throw new Error(`unexpected client require: ${name}`); });
const T = plugin.__test;

function textOf(node, out = []) {
  if (node === null || node === undefined || node === false || node === true) return out;
  if (typeof node === "string" || typeof node === "number") { out.push(String(node)); return out; }
  if (Array.isArray(node)) { for (const n of node) textOf(n, out); return out; }
  if (typeof node === "object") textOf(node.props?.children, out);
  return out;
}
const text = (node) => textOf(node).join('|');
function findNodes(node, pred, out = []) { if (!node || typeof node !== "object") return out; if (Array.isArray(node)) { node.forEach(n => findNodes(n, pred, out)); return out; } if (pred(node)) out.push(node); findNodes(node.props?.children, pred, out); return out; }

function demoPlan() {
  return [
    { id: "p1", type: "phase", title: "阶段 1 · 方案与评审", children: [{ id: "1", type: "task", title: "对齐目标", percent: 100, status: "done", step: "完成" }, { id: "2", type: "task", title: "方案通过", percent: 100, status: "done", step: "完成" }] },
    { id: "p2", type: "phase", title: "阶段 2 · 实现", children: [
      { id: "g1", type: "group", title: "并行组一 · 数据与规则", mode: "parallel", brief: "理顺数据结构、进度汇总和证据结构。", children: [{ id: "t1", type: "task", title: "方案数据结构", percent: 75, status: "running", step: "补充摘要字段校验" }, { id: "t2", type: "task", title: "进度聚合", percent: 60, status: "running", step: "验证并行组汇总" }, { id: "t3", type: "task", title: "证据模型", percent: 40, status: "running", step: "写三级结构" }] },
      { id: "g2", type: "group", title: "并行组二 · 界面", mode: "parallel", brief: "搭项目进度页、证据池和三级点击交互。", children: [{ id: "t4", type: "task", title: "项目页布局", percent: 60, status: "running", step: "方案卡片" }, { id: "t5", type: "task", title: "证据池", percent: 45, status: "running", step: "三级点击" }] },
      { id: "g3", type: "group", title: "并行组三 · 运行与交付", mode: "parallel", brief: "接运行开关、自动推进和固定字段。", children: [{ id: "t6", type: "task", title: "运行开关", percent: 50, status: "running", step: "合并开关" }, { id: "t7", type: "task", title: "反馈字段", percent: 20, status: "running", step: "去掉可选" }] },
      { id: "g4", type: "group", title: "并行组四 · 验证", mode: "parallel", brief: "跑回归用例并验证本地文件打开提示。", children: [{ id: "t8", type: "task", title: "回归用例", percent: 25, status: "running", step: "基线复跑" }, { id: "t9", type: "task", title: "桌面检查", percent: 5, status: "waiting", step: "本地文件确认提示", waitingFor: "t5" }] },
    ] },
    { id: "p3", type: "phase", title: "阶段 3 · 验收与交付", children: [{ id: "t10", type: "task", title: "整体验收", percent: 0, status: "pending", step: "待开始" }] },
  ];
}
function demoModel(over = {}) {
  const fullItems = demoPlan(); const derived = T.derivePlan(fullItems);
  return { status: { title: "侧边栏升级", goal: "让侧边栏直接回答做到哪、下一步是什么、依据在哪。", stage: "阶段 2 进行中", percent: 47, next: "证据池交互收口", updated: "2026-12-28T08:58:00+08:00", plan: { version: "v2", approvedAt: "2026-12-27", title: "已通过方案", goal: "把侧边栏改成项目展示。", deliverables: ["项目概览", "工作拆分与进度"], doneCriteria: ["进度可追溯"], inScope: ["呈现项目目标"], outOfScope: ["不把流程放前场"], acceptance: ["可点击展开"], evidence: { kind: "file", scope: "task", path: "PLAN-FROZEN.md", label: "方案原文" } }, outputs: ["方案 v2"], verified: ["基线测试"], unverified: ["真实预览"], boundaries: ["不抓外链"], risks: [{ text: "证据预览可能联网" }], needsDecision: [], blockers: [] }, fullExecution: { items: fullItems }, execution: derived, loading: false, selected: "demo", prefs: { ...T.DEFAULT_PREFS }, phaseOpen: {}, groupOpen: {}, planOpen: false, onTogglePhase() {}, onToggleGroup() {}, onTogglePlan() {}, onEvidenceJump() {}, ...over };
}

test("tabs/prefs: fixed 4-tab order (no board), default project tab, board->project migration, langPref default auto; localStorage is only used for display prefs", () => {
  assert.deepEqual(T.TABS.map(t => T.makeT("zh")(t.key)), ["项目进度", "圆桌", "证据池", "设置"]);
  assert.deepEqual(T.TABS.map(t => T.makeT("en")(t.key)), ["Project progress", "Roundtable", "Evidence pool", "Settings"]);
  assert.equal(T.TABS.map(t => t.id).join(","), "project,roundtable,evidence,settings");
  assert.equal(T.PREFS_KEY, "dsh-prw.ui-prefs.v1");
  assert.equal(T.DEFAULT_PREFS.defaultTab, "project"); assert.equal(T.DEFAULT_PREFS.defaultExpand, "current"); assert.equal(T.DEFAULT_PREFS.showDonePhases, true); assert.equal(T.DEFAULT_PREFS.compact, false);
  assert.equal(T.DEFAULT_PREFS.langPref, "auto", "default follows DSH internally (no visible follow-DSH option)");
  const store = { "dsh-prw.ui-prefs.v1": JSON.stringify({ defaultTab: "board", compact: true }) };
  globalThis.localStorage = { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = v; } };
  const p = T.loadPrefs();
  assert.equal(p.defaultTab, "project", "legacy board defaultTab migrates to project");
  assert.equal(p.compact, true); assert.equal(p.showDonePhases, true, "missing prefs fall back to defaults");
  assert.equal(p.langPref, "auto", "missing langPref falls back to auto (follow DSH)");
  const invalid = { "dsh-prw.ui-prefs.v1": JSON.stringify({ defaultTab: "nope", langPref: "fr" }) };
  globalThis.localStorage = { getItem: (k) => invalid[k] ?? null, setItem: (k, v) => { invalid[k] = v; } };
  const pi = T.loadPrefs();
  assert.equal(pi.defaultTab, "project"); assert.equal(pi.langPref, "auto");
  delete globalThis.localStorage;
  // only display prefs use localStorage; evidence expansion/state is in-memory only.
  const ls = SOURCE.match(/localStorage\./g) || [];
  assert.equal(ls.length, 2, "only loadPrefs/savePrefs touch localStorage");
  const codeOnly = SOURCE.replace(/\/\*[\s\S]*?\*\//g, "").replace(/const I18N_ROWS = \[[\s\S]*?\n    \];/, "");
  assert.ok(!/evidence.*localStorage|localStorage.*evidence/i.test(codeOnly));
  assert.ok(!/sessionStorage/.test(SOURCE));
});

test("consent gate: pure state machine + renderer — must check the box; declined shows persistent block with reopen; invalid/error is fail-closed; no tabs rendered", () => {
  const required = { status: "required", termsVersion: "v1", termsHash: "h1", terms: ["条款一", "条款二"] };
  const declined = { ...required, status: "declined" };
  assert.equal(T.consentMode(null), "loading"); // component shows the loading gate until GET consent resolves
  assert.equal(T.consentMode(required), "gate");
  assert.equal(T.consentMode(declined), "blocked");
  assert.equal(T.consentMode(declined, { reopen: true }), "gate");
  assert.equal(T.consentMode({ ...required, status: "invalid" }), "unavailable");
  assert.equal(T.consentMode({ ...required, status: "error" }), "unavailable");
  assert.equal(T.consentMode({ ...required, status: "accepted" }), "accepted");
  assert.equal(T.canAcceptConsent(required, false), false);
  assert.equal(T.canAcceptConsent(required, true), true);
  assert.equal(T.nextConsentUi({ checked: true }, { type: "decline" }).checked, false);
  assert.equal(T.nextConsentUi({ reopen: false }, { type: "reopen" }).reopen, true);
  const gate = T.renderConsentGate({ mode: "gate", consent: required, checked: false, canAccept: false, accepting: false, error: "", onCheck() {}, onAccept() {}, onDecline() {}, onReopen() {}, onReload() {} });
  const gt = text(gate);
  for (const k of ["同意后才能使用", "条款一", "我已阅读并同意以上使用条款与免责声明", "不同意，停止使用", "同意并继续"]) assert.ok(gt.includes(k), `gate shows ${k}`);
  const acceptBtn = findNodes(gate, n => n.type === "button" && text(n).includes("同意并继续"))[0];
  assert.equal(acceptBtn.props.disabled, true, "accept is disabled until the checkbox is checked");
  assert.ok(gate.props["data-prw-consent"] === "gate");
  assert.ok(!JSON.stringify(gate).includes('"role":"tablist"'), "gate renders no tabs");
  const gate2 = T.renderConsentGate({ mode: "gate", consent: required, checked: true, canAccept: true, accepting: false, error: "", onCheck() {}, onAccept() {}, onDecline() {}, onReopen() {}, onReload() {} });
  assert.equal(findNodes(gate2, n => n.type === "button" && text(n).includes("同意并继续"))[0].props.disabled, false);
  const blockedTree = T.renderConsentGate({ mode: "blocked", consent: declined, checked: false, canAccept: false, accepting: false, error: "", onCheck() {}, onAccept() {}, onDecline() {}, onReopen() {}, onReload() {} });
  const bt = text(blockedTree);
  assert.ok(bt.includes("插件功能已停用")); assert.ok(bt.includes("重新查看并同意")); assert.ok(bt.includes("DSH 自身的其他模式不受影响"));
  assert.ok(!JSON.stringify(blockedTree).includes('"role":"tablist"'));
  const unavailable = T.renderConsentGate({ mode: "unavailable", consent: { ...required, status: "error" }, checked: false, canAccept: false, accepting: false, error: "read failed", onCheck() {}, onAccept() {}, onDecline() {}, onReopen() {}, onReload() {} });
  assert.ok(text(unavailable).includes("同意状态不可用")); assert.ok(!JSON.stringify(unavailable).includes('"role":"tablist"'));
});

test("plan derivation: direct children equal-weight aggregation reproduces the approved demo (47% total; 58/53/35/15 groups; 40% current phase); active phase = phase 2", () => {
  const derived = T.derivePlan(demoPlan());
  assert.deepEqual(derived.map(n => n.pct), [100, 40, 0]);
  assert.equal(T.overallPct(derived), 47);
  const p2 = derived[1];
  assert.deepEqual(p2.children.map(g => g.pct), [58, 53, 35, 15]);
  assert.equal(T.activePhaseIndex(derived), 1);
  assert.equal(derived[0].status, "done"); assert.equal(derived[2].status, "pending");
  const map = T.indexTasks(derived);
  assert.equal(map["t9"].waitingFor, "t5"); assert.equal(map["t5"].title, "证据池");
  // legacy/leaf handling: leaf without percent => 0; parent with one running child => running
  assert.equal(T.derivePlan([{ id: "x", type: "task", title: "x", status: "running" }])[0].pct, 0);
});

test("project page: default only current phase open; groups folded with one-line '在做什么' brief; expand shows tasks/pct/wait badge; plan full text + evidence jump; no settings/log controls; no internal process words", () => {
  const m = demoModel();
  const tree = T.renderProjectPage(m); const t = text(tree);
  assert.ok(t.includes("47%"), "overall derived percentage shown");
  assert.ok(t.includes("侧边栏升级") && t.includes("让侧边栏直接回答"));
  assert.ok(t.includes("已通过方案") && t.includes("查看方案全文"), "plan header + expand control stay visible");
  assert.ok(!t.includes("项目概览"), "plan details (title/deliverables) are folded until expanded");
  assert.ok(!t.includes("不把流程放前场"), "plan full text collapsed by default");
  // phase 1/3 tasks hidden; phase headers visible
  assert.ok(!t.includes("对齐目标"), "non-current phase children hidden by default");
  assert.ok(!t.includes("整体验收"), "pending phase children hidden by default");
  // collapsed groups: child tasks hidden; the long "what it does" brief is no longer shown (declutter)
  for (const k of ["在做什么：", "理顺数据结构、进度汇总和证据结构。", "搭项目进度页、证据池和三级点击交互。"]) assert.ok(!t.includes(k), `collapsed group brief removed from the visible layer: ${k}`);
  assert.ok(!t.includes("方案数据结构"), "group children hidden while folded");
  assert.ok(!t.includes("证据模型"));
  // expand one group: children, pct, waiting badge + tooltip target
  const m2 = demoModel({ groupOpen: { g1: true, g4: true }, planOpen: true });
  const tree2 = T.renderProjectPage(m2); const t2 = text(tree2);
  assert.ok(t2.includes("方案数据结构") && t2.includes("75%") && t2.includes("证据模型") && t2.includes("40%"));
  assert.ok(t2.includes("等 #t5 完成"), "waiting label points at the target id");
  // explicit per-task status text (M-10): running / waiting / done / pending / blocked labels are not color-only
  for (const label of ["进行中", "等待依赖", "已完成"]) assert.ok(t2.includes(label), `task row shows status text ${label}`);
  const statusTags = findNodes(tree2, n => n.props && n.props["data-task-status"]);
  assert.ok(statusTags.length >= 5, "every visible task row (2 expanded groups: 5 tasks) carries an explicit status marker");
  assert.equal(statusTags.some(t => t.props["data-task-status"] === "waiting"), true);
  const wait = findNodes(tree2, n => n.type === "span" && n.props.title && String(n.props.title).includes("等待任务 t5"))[0];
  assert.ok(wait, "waiting badge has a tooltip naming the awaited task");
  assert.ok(t2.includes("不把流程放前场") && t2.includes("项目概览") && t2.includes("在证据池查看方案原文"), "expanded plan shows content + evidence jump");
  // expand non-current phase via phaseOpen override
  const m3 = demoModel({ phaseOpen: { p1: true } });
  assert.ok(text(T.renderProjectPage(m3)).includes("对齐目标"));
  // settings / log controls are NOT on the project page
  const json = JSON.stringify(tree);
  for (const k of ["免费 PRW", "记一条项目日志", "自定义 Review 规则", "role\":\"switch\""]) assert.ok(!json.includes(k), `project page must not contain settings control ${k}`);
  assert.equal(findNodes(tree, n => n.type === "input" || n.type === "select").length, 0, "project page has no settings/form controls (text like 自动推进 in a task brief is still project content)");
  // no internal workflow words in the front-stage page
  for (const k of ["圆桌", "蓝红", "PM", "Review", "WH", "阶段门"]) assert.ok(!t.includes(k), `front-stage project page must not show ${k}`);
  const evTags = findNodes(tree2, n => n.type === "button" && text(n).includes("在证据池查看方案原文"));
  assert.equal(evTags.length, 1);
});

test("project page: legacy project without execution-plan falls back to status.blocks; old settings/log content is not shown there", () => {
  const m = { status: { title: "旧项目", stage: "build", percent: 42, blocks: [{ id: "A", state: "running", percent: 42, owner: "Lead" }], blockers: ["等审批"] }, fullExecution: null, execution: null, prefs: { ...T.DEFAULT_PREFS }, phaseOpen: {}, groupOpen: {}, planOpen: false, loading: false, selected: "old", onTogglePhase() {}, onToggleGroup() {}, onTogglePlan() {}, onEvidenceJump() {} };
  const t = text(T.renderProjectPage(m));
  assert.ok(t.includes("旧项目") && t.includes("42%") && t.includes("A") && t.includes("running"));
  assert.ok(t.includes("旧项目未提供 execution-plan.json"));
  assert.ok(t.includes("需要留意") && t.includes("阻塞：等审批"));
  assert.ok(!t.includes("计划中的…") && !t.includes("免费 PRW"));
});

test("evidence page: default only titles; with summary requires title→summary→link; no-summary items jump straight to link layer; no path/url before the link layer; external links are safe anchors", () => {
  const items = [
    { key: "file:task:PLAN.md", kind: "file", title: "已通过的方案 v2", summary: "方案摘要正文。", label: "PLAN.md", path: "PLAN.md", workspacePath: ".dsh/tasks/demo/PLAN.md", state: "present", openable: true, risk: "active", fullWarning: true, summaryRefs: [{ summaryId: "s1" }], evidenceIds: ["ev-plan"] },
    { key: "url:https://example.com/doc", kind: "url", title: "外部文档", summary: null, label: "外部文档", url: "https://example.com/doc?x=1", displayUrl: "https://example.com/doc", state: "unverified", openable: true, risk: "active", fullWarning: true, summaryRefs: [], evidenceIds: [] },
    { key: "file:task:gone.md", kind: "file", title: "缺失条目", summary: "这条已缺失。", label: "gone.md", path: "gone.md", state: "missing", stateReason: "原文缺失", openable: false, risk: "active", fullWarning: true, summaryRefs: [], evidenceIds: [] },
    { key: "file:task:old.md", kind: "file", title: "已撤下条目", summary: "这条已撤下。", label: "old.md", path: "old.md", state: "withdrawn", stateReason: "已撤下", openable: false, withdrawn: { at: "2026-12-28", reason: "登记错误" }, risk: "active", fullWarning: true, summaryRefs: [], evidenceIds: [] },
  ];
  const evidence = { ok: true, manifest: { status: "ok", errors: [] }, summaries: { status: "ok", count: 1, errors: [] }, items };
  const base = { evidence, evidenceError: "", loading: false, ui: { evSummaryOpen: {}, evLinksOpen: {} }, onToggleEvidenceSummary() {}, onToggleEvidenceLinks() {}, onRequestOpen() {} };
  const t0 = text(T.renderEvidencePage(base));
  for (const k of ["已通过的方案 v2", "外部文档", "缺失条目", "已撤下条目"]) assert.ok(t0.includes(k), `title visible: ${k}`);
  assert.ok(!t0.includes("方案摘要正文"), "summary hidden by default");
  assert.ok(!t0.includes("PLAN.md") && !t0.includes("example.com"), "no path/url before the link layer");
  assert.ok(!JSON.stringify(T.renderEvidencePage(base)).includes("https://example.com/doc?x=1"), "href is not in the default tree");
  // with summary open: summary visible, link layer still hidden
  const t1tree = T.renderEvidencePage({ ...base, ui: { evSummaryOpen: { "file:task:PLAN.md": true }, evLinksOpen: {} } });
  const t1 = text(t1tree);
  assert.ok(t1.includes("方案摘要正文")); assert.ok(t1.includes("查看原文 / 直达链接 →")); assert.ok(!t1.includes("PLAN.md") , "link not shown until the link layer is opened");
  // link layer opened: path/link button visible
  const t2tree = T.renderEvidencePage({ ...base, ui: { evSummaryOpen: { "file:task:PLAN.md": true }, evLinksOpen: { "file:task:PLAN.md": true, "url:https://example.com/doc": true, "file:task:gone.md": true, "file:task:old.md": true } } });
  const t2 = text(t2tree);
  assert.ok(t2.includes("PLAN.md") && t2.includes("打开原文"));
  const anchors = findNodes(t2tree, n => n.type === "a");
  assert.equal(anchors.length, 1); assert.equal(anchors[0].props.href, "https://example.com/doc?x=1"); assert.equal(anchors[0].props.target, "_blank"); assert.match(anchors[0].props.rel, /noopener/); assert.match(anchors[0].props.rel, /noreferrer/);
  assert.ok(!JSON.stringify(t2tree).includes("<img"), "no remote image/iframe is rendered");
  // missing/withdrawn entries: no open button, reason shown
  assert.ok(t2.includes("原文缺失")); assert.ok(t2.includes("已撤下"));
  const openButtons = findNodes(t2tree, n => n.type === "button" && n.props["data-ev-open"]);
  assert.equal(openButtons.length, 1, "only the present/openable local item has an open button");
  assert.equal(openButtons[0].props["data-ev-open"], "file:task:PLAN.md");
  // no-summary item: no summary layer; evLinksOpen directly shows the URL anchor (N1)
  const n1tree = T.renderEvidencePage({ ...base, ui: { evSummaryOpen: {}, evLinksOpen: { "url:https://example.com/doc": true } } });
  assert.ok(text(n1tree).includes("https://example.com/doc"));
  const n1btn = findNodes(n1tree, n => n.type === "button" && n.props["data-ev-title"] === "url:https://example.com/doc")[0];
  assert.equal(n1btn.props["aria-expanded"], true, "no-summary title click goes straight to the link layer");
  // invalid ref / manifest-broken notes
  const broken = text(T.renderEvidencePage({ ...base, ui: { evSummaryOpen: {}, evLinksOpen: { "file:task:PLAN.md": true, "invalid:s1:0": true } }, evidence: { ...evidence, manifest: { status: "invalid", errors: [{}, {}] }, items: [{ ...items[0], summary: null, manifestNote: "清单暂不可读，关联/撤下/基线未知", idIssue: "id_location_mismatch" }, { key: "invalid:s1:0", kind: "invalid", title: "旧格式引用", state: "blocked", invalidRef: { reason: "旧格式/缺少自含定位，不可直达" }, openable: false, summaryRefs: [] }] } }));
  for (const k of ["证据清单暂不可读", "清单暂不可读，关联/撤下/基线未知", "清单关联不一致", "旧格式/缺少自含定位，不可直达"]) assert.ok(broken.includes(k), `degraded notes shown: ${k}`);
});

test("local open confirmation gate: disclosure text (localStorage path, not offline), cancel/confirm buttons; only the confirm handler can call openResource; address built from current session + workspace path", () => {
  const item = { key: "file:task:PLAN.md", title: "已通过的方案 v2", label: "PLAN.md", path: "PLAN.md", workspacePath: ".dsh/tasks/demo/PLAN.md", line: 13, state: "present", openable: true, risk: "active", fullWarning: true, summary: "x" };
  let cancelled = 0, confirmed = 0;
  const gate = T.renderConfirmGate({ item, onCancel: () => { cancelled++; }, onConfirm: () => { confirmed++; } });
  const gt = text(gate);
  for (const k of ["打开本地预览前请确认", "dsh.sidebar-right.v1.<sessionId>", "原文内容不因此写入 localStorage", "不是离线只读", "沙箱脚本", "继续由 DSH 打开", "取消"]) assert.ok(gt.includes(k), `confirm gate discloses ${k}`);
  const btns = findNodes(gate, n => n.type === "button");
  btns.find(b => text(b) === "取消").props.onClick(); btns.find(b => text(b) === "继续由 DSH 打开").props.onClick();
  assert.equal(cancelled, 1); assert.equal(confirmed, 1);
  assert.equal(T.evidenceAddress("session 1", ".dsh/tasks/demo/PLAN.md"), "dsh-resource://file/session/session%201/.dsh/tasks/demo/PLAN.md");
  assert.equal(T.evidenceAddress("s", "dsh-prw/a b/中文.md"), "dsh-resource://file/session/s/dsh-prw/a%20b/%E4%B8%AD%E6%96%87.md");
  // static: no preview/open side effects outside confirmOpenLocal (renderers never call openResource)
  const rendererPart = SOURCE.slice(SOURCE.indexOf("function renderEvidenceLink"), SOURCE.indexOf("function renderConfirmGate"));
  assert.ok(!rendererPart.includes("openResource"), "evidence renderers never call openResource");
  assert.ok(!SOURCE.includes("dangerouslySetInnerHTML"), "all text is rendered as text (no HTML injection)");
  // the only openResource calls live in confirmOpenLocal/fallback assignment
  const calls = SOURCE.match(/\.openResource\(/g) || [];
  assert.equal(calls.length, 2, "actions.openResource + ctx.sidebarRight.openResource fallback only");
  // opening is gated: requestOpenLocal only sets confirmItem; confirmOpenLocal performs the call
  assert.ok(/function requestOpenLocal\(item\) \{ if \(!item \|\| item\.state !== 'present' \|\| !item\.openable\) return; setConfirmItem\(item\); \}/.test(SOURCE));
  assert.ok(/function confirmOpenLocal\(\) \{\s*const item = confirmItem; setConfirmItem\(null\);/.test(SOURCE));
});

test("settings page (P1+P2): 4 real switches (auto-advance, auto feedback upload, single free PRW, automatic off-peak) + compact adv status + counts-only upload + folded prefs/rules/feedback/backstage run-log+diagnostics + model card; no planned rows; no fake free claims", () => {
  const prefs = { ...T.DEFAULT_PREFS, defaultTab: "evidence", compact: true };
  const consent = { status: "accepted", termsVersion: "2026-12-28.2", termsHash: "a".repeat(64), terms: ["1. 开发辅助工具：不保证结果，不构成专业建议。", "2. 禁止违法用途：诈骗、洗钱、赌博等。", "3. 用户自行负责。", "4. 持牌专业审查。", "5. 非法律意见，发布前专业审阅。"], consent: { acceptedAt: "t" } };
  const fbForm = { type: "bug", title: "", description: "", steps: "", expected: "", contact: "", submissionId: "11111111-1111-4111-8111-111111111111", result: null };
  const at = 1798429500000;
  const m = {
    status: { title: "Demo", stage: "build", percent: 30, freePrw: true }, prefs, consent,
    autoAdvance: { enabled: true, managed: true, ledger: { retiredCount: 1 }, runtime: { lastCheckAt: at, lastCheckResult: "normal", nextCheckAt: at + 300000, lastError: { at: at - 1000, taskId: "demo", reason: "rate_limited" }, lastFiredAt: null, recent: [] } },
    autoFeedback: { enabled: true, tokenAvailable: true, tokenSource: "desktop-token", stats: { uploaded: 2, failed: 1, rate_limited: 1, label_unverified: 1, unknown_outcome: 1, drafted: 1, lastErrorCode: "http_401", lastIssueUrl: "https://github.com/c27g58byzd-dev/prw/issues/7" }, records: [{ fingerprint: "abcdef0123456789", status: "unknown_outcome", lastError: "network_error", repostNotBefore: 1, issueUrl: null, draftFile: "C:\\\\tmp\\\\auto-feedback-draft.md" }, { fingerprint: "0123456789abcdef", status: "failed", lastError: "http_401", draftFile: "C:\\\\tmp\\\\failed-draft.md" }] },
    peak: { ok: true, auto: false, writable: true, isPeak: false, provider: null, model: null, nextTransitionAt: null }, onTogglePeakAuto() {},
    models: { ok: true, allowed: [{ provider: "provA", model: "fast-1" }], allowedStatus: "ok", writable: true, roles: { PM: { pin: null, state: "default" }, Review: { pin: { provider: "provA", model: "fast-1" }, state: "manual" }, WH: { pin: null, state: "default" } }, lead: { readonly: true, route: null, note: "当前 Lead 路由暂不可读取；请在 /model 或 composer 查看（PRW 不写/不保证免费）" }, free: { ok: true, enabled: false, state: "OFF", label: "未启用（默认/手动）", kicker: "免费优先（仅 PRW 新派发子代理，本次运行；开启时验证 / 降级时每 300s 快检）", roles: { PM: { pin: null, source: "default", effective: null, verified: false, degraded: false, observed: [], note: "默认（DSH 原生默认/继承，可能收费）" }, Review: { pin: { provider: "provA", model: "fast-1" }, source: "manual", effective: { provider: "provA", model: "fast-1" }, verified: false, degraded: false, observed: [], note: "手动固定" }, WH: { pin: null, source: "default", effective: null, verified: false, degraded: false, observed: [], note: "默认（DSH 原生默认/继承，可能收费）" } }, notes: {}, candidates: [], lastFast: null, lastError: null, verifyError: null } },
    saving: false, retryMessage: "已重试：1 条", logs: [{ ts: "2026-12-28T15:10:00+08:00", actor: "lead", type: "review", message: "产物门 PASS 90.6", data: { kind: "run-record", runType: "Review", result: "pass", summary: "PASS 90.6/100", detail: "五维明细", files: ["reviews/x.md"] } }],
    logForm: { actor: "Lead", type: "decision", message: "", evidence: "" }, rulesText: "规则 A", rulesSaved: true, fbForm, fbResult: null,
    onChangePref() {}, onToggleFreePrw() {}, onToggleAutoAdvance() {}, onToggleAutoFeedback() {}, onRetryFeedback() {}, onRetryRecord() {}, onSubmitLog() {}, onLogForm() {}, onSaveRules() {}, onRulesText() {}, onFbForm() {}, onSubmitFeedback() {}, onChangeModel() {},
  };
  const tree = T.renderSettingsPage(m); const t = text(tree); const json = JSON.stringify(tree);
  const switches = findNodes(tree, n => n.type === "input" && n.props.role === "switch");
  assert.equal(switches.length, 4, "exactly four real run switches");
  assert.deepEqual(switches.map(x => x.props["aria-label"]), ["自动推进开关", "自动上传反馈开关", "免费 PRW 开关", "自动错峰开关"]);
  assert.equal(switches[0].props.checked, true); assert.equal(switches[1].props.checked, true); assert.equal(switches[1].props.disabled, false, "automatic feedback upload stays checked by default from the Host state");
  assert.equal(switches[2].props.checked, false); assert.equal(switches[2].props.disabled, false, "free PRW single switch is real when the Host view is available and writable");
  assert.equal(switches[3].props.checked, false, "automatic off-peak defaults to unchecked (Host auto=false)"); assert.equal(switches[3].props.disabled, false);
  assert.equal(findNodes(tree, n => n.props && n.props["data-prw-free-switch"] === "true").length, 1, "free PRW has exactly one switch (single entry)");
  assert.equal(findNodes(tree, n => n.props && n.props["data-prw-free-cancel"] === "true").length, 0, "no cancel/close free PRW button");
  assert.equal(findNodes(tree, n => n.props && n.props["data-prw-free-revalidate"] === "true").length, 0, "revalidate hidden while free PRW is OFF");
  assert.equal(findNodes(tree, n => n.props && n.props["data-planned"] === "true").length, 0, "no planned rows");
  assert.equal(t.includes("规划中"), false);
  assert.ok(t.includes("免费优先（仅 PRW 新派发子代理，本次运行；开启时验证 / 降级时每 300s 快检）"), "kicker shown (free priority only for new PRW subagent dispatches this run)");
  assert.ok(!t.includes("免费优先已生效"), "OFF must not claim the free priority is active");
  assert.ok(t.includes("旧 status.freePrw 标记·未生效（不产生活动计划，以当前免费状态为准）"), "old status.freePrw=true is labelled legacy/not an active plan");
  // compact auto-advance status line
  const adv = findNodes(tree, n => n.props && n.props["data-prw-adv-status"] === "true")[0]; const atxt = text(adv);
  for (const k of ["最近自检", "正常（未注入）", "下次检查", "最近异常", "rate_limited"]) assert.ok(atxt.includes(k), "adv status has " + k);
  // main switches block: counts only (diagnostics live in backstage)
  const swBlock = findNodes(tree, n => n.props && n.props["data-prw-run-switches"] === "true")[0]; const swTxt = text(swBlock);
  assert.ok(swTxt.includes("立即重试"), "retry button stays visible only when a retry is pending");
  const rulesBox = findNodes(tree, n => n.props && n.props["data-prw-fixed-rules"] === "true")[0];
  assert.ok(rulesBox && rulesBox.type === "details" && rulesBox.props.open !== true, "rules & safety notes are default-collapsed");
  const rulesTxt = text(rulesBox);
  assert.ok(rulesTxt.includes("已上传 2") && rulesTxt.includes("待重试 1") && rulesTxt.includes("失败 1"), "upload counts live in the folded rules notes");
  for (const k of ["label 未验证", "最近错误码", "http_401", "本机凭据可用", "对账（搜索已有 Issue）", "仍未找到，我确认再新建一条（可能重复）"]) assert.ok(!swTxt.includes(k), "main area stays clean of diagnostic: " + k);
  assert.ok(!t.includes("本机凭据可用（desktop-token）") || text(findNodes(tree, n => n.props && n.props["data-prw-upload-diag"] === "true")[0]).includes("本机凭据可用"), "credentials detail only in upload diagnostics");
  // 7 prefs folded in one details
  const dr = findNodes(tree, n => n.type === "details" && n.props["data-prw-display-prefs"] === "true")[0]; assert.ok(dr); assert.notEqual(dr.props.open, true, "display prefs default collapsed");
  const prefInputs = findNodes(tree, n => n.type === "input" && n.props["data-pref"]); assert.equal(prefInputs.length, 5);
  const prefSelects = findNodes(tree, n => n.type === "select" && n.props["data-pref"]); assert.equal(prefSelects.map(x => x.props["data-pref"]).sort().join(","), "defaultExpand,defaultTab");
  assert.equal(prefSelects.find(x => x.props["data-pref"] === "defaultTab").props.value, "evidence");
  const tabSel = prefSelects.find(x => x.props["data-pref"] === "defaultTab");
  const tabOpts = findNodes(tabSel, n => n.type === "option").map(o => [o.props.value, text(o)]);
  assert.deepEqual(tabOpts, [["project", "项目进度"], ["roundtable", "圆桌"], ["evidence", "证据池"], ["settings", "设置"]], "default-tab select offers only the 4 remaining tabs (no board)");
  assert.equal(prefInputs.find(x => x.props["data-pref"] === "compact").props.checked, true);
  // fixed rules: three sentences with all required phrases
  const rules = findNodes(tree, n => n.type === "details" && n.props["data-prw-fixed-rules"] === "true")[0]; const rtxt = text(rules);
  for (const k of ["脱敏始终开启", "环境 + 当前项目进度摘要 + 最近 20 条日志", "证据原文/凭据不进反馈", "异常时自动生成本地反馈草稿（仅本机、始终开启）", "关闭自动上传只写本地草稿不联网、上传失败也保留本地草稿", "阻塞 / 需你决定 / 不可逆 / 付费 / 登录 / 跨系统", "最多 3 次 / 10 分钟", "本地文档打开前确认", "外链不预取", "刷新固定每 5 秒"]) assert.ok(rtxt.includes(k), "fixed rules: " + k);
  // feedback form folded with 6 fields + fixed note + no opt-out
  const fb = findNodes(tree, n => n.type === "details" && n.props["data-prw-feedback-form"] === "true")[0]; assert.ok(fb); assert.notEqual(fb.props.open, true);
  const fbt = text(fb); for (const k of ["反馈类型", "反馈标题", "反馈描述", "复现步骤", "预期结果", "联系方式"]) assert.ok(JSON.stringify(fb).includes(k), "feedback field aria: " + k);
  for (const k of ["固定附带（不可关闭）", "证据条目不会进入反馈", "生成并上传（公开 Issue）", "公开上传"]) assert.ok(fbt.includes(k), "feedback form: " + k);
  for (const k of ["includeEnv", "includeLogs", "includeStatus"]) assert.ok(!json.includes(k), "no include* opt-out: " + k);
  // model card: Lead readonly, 3 role selects, P1 free not available
  const mc = findNodes(tree, n => n.props && n.props["data-prw-model-card"] === "true")[0]; const mt = text(mc);
  const sels = findNodes(mc, n => n.type === "select" && n.props["data-prw-model-role"]);
  assert.deepEqual(sels.map(x => x.props["data-prw-model-role"]), ["PM", "Review", "WH"], "exactly the three role selects carry data-prw-model-role");
  assert.equal(findNodes(mc, n => n.type === "select" && n.props["data-prw-paid-fallback-select"] === "true").length, 1, "paid fallback select is separate from the role selects");
  assert.equal(findNodes(mc, n => n.type === "select" && /Lead/.test(String(n.props["aria-label"] || ""))).length, 0, "no Lead select");
  assert.ok(mt.includes("当前 Lead 路由暂不可读取；请在 DSH 原生选择器（/model 或 composer）里查看。") && mt.includes("默认 ≠ 免费，可能收费") && mt.includes("下一次新派发生效"));
  assert.ok(!mt.includes("只读"), "Lead row drops the read-only wording");
  assert.ok(mt.includes("未启用（默认/手动）· 零扫描")); assert.ok(!mt.includes("规划中")); assert.ok(!mt.includes("预览版")); assert.ok(!/全员免费|永久免费|所有角色都免费|绝不转收费/.test(mt));
  assert.equal(sels[0].props.value, "default"); assert.equal(sels[1].props.value, JSON.stringify({ provider: "provA", model: "fast-1" }));
  assert.equal(text(findNodes(mc, n => n.props && n.props["data-prw-model-state"] === "Review")[0]).includes("可能收费"), true, "short state for a manual pin while free PRW is off");
  assert.ok(mt.includes("手动固定（可能收费）"), "full manual-pin chip stays in the folded model notes");
  // backstage folded: run log (derived from task run-record + watchdogLog/runtime) + upload diagnostics + log form + review rules
  const bs = findNodes(tree, n => n.type === "details" && n.props["data-prw-backstage"] === "true")[0]; assert.ok(bs); assert.notEqual(bs.props.open, true, "backstage default collapsed");
  const bt = text(bs);
  for (const k of ["后台细节", "运行记录", "PASS 90.6/100", "五维明细", "reviews/x.md", "上传与诊断", "auto-feedback", "c27g58byzd-dev/prw", "abcdef0123456789", "对账（搜索已有 Issue）", "仍未找到，我确认再新建一条（可能重复）", "最近错误码：http_401", "记一条项目日志", "自定义 Review 规则（本项目）", "保存 Review 规则"]) assert.ok(bt.includes(k), "backstage: " + k);
  const rl = findNodes(bs, n => n.type === "details" && n.props["data-prw-runlog"] === "true")[0]; assert.ok(rl && rl.props.open !== true, "run log folded inside backstage");
  const ritems = findNodes(rl, n => n.type === "details" && n.props["data-prw-run-item"] === "true"); assert.ok(ritems.length >= 1); assert.ok(ritems.every(x => x.props.open !== true), "run items collapsed");
  // no token -> honest diagnostics
  const blocked = text(T.renderSettingsPage({ ...m, autoFeedback: { ...m.autoFeedback, tokenAvailable: false, tokenSource: null } }));
  assert.ok(blocked.includes("本机凭据不可用"));
  // disclaimer + repo footer unchanged
  for (const k of ["免责声明", "禁止违法用途：诈骗、洗钱、赌博等。", "持牌专业审查", "非法律意见，发布前专业审阅", "源码：", "dsh-prw ↗"]) assert.ok(t.includes(k), "footer: " + k);
  assert.equal(findNodes(tree, n => n.type === "a" && n.props.href === "https://github.com/c27g58byzd-dev/prw").length, 1);
});

test("deriveOutputChecks + renderOutputChecks: collapsed counts summary, four short-row groups (max 5 + 还有 N 条), legacy fallback, empty; deriveRunRecords merges task+watching logs, runtime dedupe, legacy fallback", () => {
  const structured = { outputChecks: { items: [
    ...Array.from({ length: 7 }, (_, i) => ({ group: "outputs", title: "产出条目" + (i + 1), kind: "功能", state: "done", at: "2026-12-28T15:00:00+08:00" })),
    { group: "verified", title: "npm test 185/185 通过", kind: "测试", state: "passed" }, { group: "unverified", title: "真实 GUI 探针", state: "pending" }, { group: "boundaries", title: "预览版不含免费自动分配", state: "info" },
  ] } };
  const d = T.deriveOutputChecks(structured);
  assert.equal(d.source, "structured"); assert.deepEqual([d.counts.outputs, d.counts.verified, d.counts.unverified, d.counts.boundaries], [7, 1, 1, 1]);
  const g = d.groups.find(x => x.key === "outputs"); assert.equal(g.shown.length, 5); assert.equal(g.hidden, 2);
  const tree = T.renderOutputChecks(structured); const t = text(tree);
  assert.equal(tree.type, "details"); assert.notEqual(tree.props.open, true, "outputs/checks default collapsed");
  assert.ok(text(findNodes(tree, n => n.props && n.props["data-prw-oc-counts"] === "true")[0]).includes("已产出 7 · 已验证 1 · 待验证 1"));
  assert.equal(findNodes(tree, n => n.props && n.props["data-prw-oc-group"]).length, 4);
  assert.equal(findNodes(tree, n => n.props && n.props["data-prw-oc-row"]).length, 8);
  assert.ok(t.includes("还有 2 条 → 后台细节 / 运行记录")); assert.equal(t.includes("输出条目1；"), false);
  // legacy fallback: long strings become short titles (no joined semicolon blob), grouped
  const legacy = { outputs: ["已完成：侧边栏 v2（第一段说明；第二段很长的内部细节不应出现在短标题）"], verified: ["基线 106 项通过；另一段"], unverified: ["真实 openResource 预览探针 BLOCKED；细节"], boundaries: ["同意门不阻止其它模式"] };
  const dl = T.deriveOutputChecks(legacy); assert.equal(dl.source, "legacy"); assert.deepEqual([dl.counts.outputs, dl.counts.verified, dl.counts.unverified, dl.counts.boundaries], [1, 1, 1, 1]);
  const lt = text(T.renderOutputChecks(legacy));
  for (const k of ["已产出（1）", "已验证（1）", "尚未验证（1）", "已知边界（1）", "侧边栏 v2", "基线 106 项通过", "真实 openResource 预览探针 BLOCKED", "同意门不阻止其它模式"]) assert.ok(lt.includes(k), "legacy group row: " + k);
  assert.equal(lt.includes("第二段很长的内部细节"), false, "long legacy detail is not shown in the short row");
  assert.ok(!/side|产出与检查 3 \/ 7|112 \/ 112/.test(lt));
  // empty
  const de = T.deriveOutputChecks({}); assert.equal(de.source, "empty"); assert.ok(text(T.renderOutputChecks({})).includes("尚未记录产出与检查结果"));
  // legacy project page still renders via renderProjectPage without structured fields
  const pt = text(T.renderProjectPage({ status: { title: "旧项目", stage: "build", percent: 20, outputs: ["文档初稿；细节"], verified: [], unverified: ["真实 token BLOCKED"], boundaries: [] }, prefs: { ...T.DEFAULT_PREFS }, loading: false, selected: "x" }));
  assert.ok(pt.includes("产出与检查") && pt.includes("已产出 1 · 已验证 0 · 待验证 1") && pt.includes("真实 token BLOCKED"));
  // deriveRunRecords: task run-record + watchdogLog + legacy watchdog + runtime-only event; dedupe by ts+result+summary
  const at = 1798429500000;
  const recs = T.deriveRunRecords([{ ts: "2026-12-28T15:10:00+08:00", actor: "lead", type: "review", message: "m", data: { kind: "run-record", runType: "Review", result: "pass", summary: "PASS", detail: "d", files: ["f.md"] } }, { ts: "2026-12-28T15:00:00+08:00", actor: "自动推进", type: "watchdog", message: "旧看门狗提醒" }, { ts: "2026-12-28T14:00:00+08:00", actor: "pm", type: "decision", message: "决策摘要", evidence: "e.md" }], { lastError: { at: at - 5000, taskId: "demo", reason: "rate_limited" }, lastFiredAt: null }, [{ at, result: "normal", taskId: "demo", summary: "心跳正常，未注入", detail: "x" }, { at: at + 1000, result: "injected", taskId: "demo", summary: "已注入", detail: "y" }, { at: at + 2000, result: "rate_limited", taskId: "demo", summary: "限频跳过", detail: "z" }, { at: at + 3000, result: "switch", taskId: null, summary: "自动推进 已暂停", detail: "" }]);
  assert.ok(recs.some(x => x.type === "开关" && x.summary === "自动推进 已暂停")); assert.ok(recs.every((x, i) => i === 0 || recs[i - 1].ts >= x.ts), "sorted newest first"); assert.ok(recs.some(x => x.type === "自检" && x.result === "rate_limited" && x.summary === "限频跳过")); assert.ok(recs.some(x => x.type === "自检" && x.result === "injected"));
  assert.ok(recs.some(x => x.type === "Review" && x.result === "pass" && x.files[0] === "f.md")); assert.ok(recs.some(x => x.type === "自检" && x.summary === "旧看门狗提醒")); assert.ok(recs.some(x => x.type === "决策" && x.summary === "决策摘要"));
  assert.ok(recs.length <= 100); assert.equal(recs.filter(x => x.ts === at && x.result === "normal").length, 1, "dedupe");
});

test("removed board UI: no page/state/request code in client.js; the Host board API and data stay intact; old prefs defaultTab 'board' migrates to 'project'", () => {
  assert.equal(T.renderBoardPage, undefined, "renderBoardPage removed from the client");
  assert.ok(!/renderBoardPage|loadBoard|postBoard|setBoardStatus|getBoard/.test(SOURCE), "no board page/state/request helpers in client.js");
  assert.ok(!SOURCE.includes("留言板"), "no board UI copy in client.js");
  assert.ok(!SOURCE.includes("data-prw-page': 'board"), "no board page marker");
  assert.deepEqual(T.TAB_IDS, ["project", "roundtable", "evidence", "settings"]);
  // legacy persisted defaultTab 'board' is migrated on read, never selected as a tab
  const store = { "dsh-prw.ui-prefs.v1": JSON.stringify({ defaultTab: "board" }) };
  globalThis.localStorage = { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = v; } };
  assert.equal(T.loadPrefs().defaultTab, "project");
  delete globalThis.localStorage;
  // backend board API/data are preserved (not part of the UI removal)
  const idx = fs.readFileSync(path.join(HERE, "..", "index.js"), "utf8");
  assert.ok(idx.includes("/api/prw-progress/board"), "backend board route retained");
  assert.ok(fs.existsSync(path.join(HERE, "..", "lib", "prw-board.mjs")), "backend board module retained");
  // community entry now lives in Settings only
  assert.ok(SOURCE.includes("data-prw-contact-section") && !SOURCE.includes("renderBoardPage"));
});

test("project page: direct tasks under a phase render as task rows (not as empty parallel groups): status text, data-task-status and steps present", () => {
  const plan = [{ id: "p1", type: "phase", title: "阶段 1", children: [
    { id: "a", type: "task", title: "直属任务A", percent: 100, status: "done", step: "完成：A" },
    { id: "b", type: "task", title: "直属任务B", percent: 30, status: "running", step: "正在做 B" },
    { id: "c", type: "task", title: "直属任务C", percent: 0, status: "blocked", step: "被阻塞 C" },
    { id: "d", type: "task", title: "直属任务D", percent: 0, status: "pending", step: "待开始 D" },
    { id: "e", type: "task", title: "直属任务E", percent: 10, status: "waiting", step: "等待 E", waitingFor: "b" },
  ] }];
  const m = { status: { title: "直属任务项目", stage: "build", percent: 50 }, fullExecution: { items: plan }, execution: T.derivePlan(plan), loading: false, selected: "x", prefs: { ...T.DEFAULT_PREFS }, phaseOpen: { p1: true }, groupOpen: {}, planOpen: false, onTogglePhase() {}, onToggleGroup() {}, onTogglePlan() {}, onEvidenceJump() {} };
  const tree = T.renderProjectPage(m); const t = text(tree);
  for (const k of ["直属任务A", "直属任务B", "直属任务C", "直属任务D", "直属任务E", "正在做 B", "被阻塞 C", "等 #b 完成"]) assert.ok(t.includes(k), "direct task row shows " + k);
  assert.ok(!t.includes("并行 · 0 项"), "a direct task is never rendered as an empty parallel group");
  const tags = findNodes(tree, n => n.props && n.props["data-task-status"]).map(n => n.props["data-task-status"]);
  assert.deepEqual(tags, ["done", "running", "blocked", "pending", "waiting"], "all five statuses of direct tasks are explicit");
  assert.ok(t.includes("已完成") && t.includes("进行中") && t.includes("阻塞") && t.includes("等待依赖") && t.includes("未开始"));
});

test("outputs/checks: hidden rows render a real button [data-prw-oc-more] whose onClick calls onOpenRunLog (rev.9b)", () => {
  const st = { outputChecks: { items: Array.from({ length: 7 }, (_, i) => ({ group: "outputs", title: "条目" + (i + 1), kind: "功能", state: "done", at: "2026-12-28T15:00:00+08:00" })) } };
  let called = 0; const tree = T.renderOutputChecks(st, () => { called++; });
  const btn = findNodes(tree, n => n.type === "button" && n.props["data-prw-oc-more"] === "outputs")[0];
  assert.ok(btn, "more button rendered"); assert.equal(typeof btn.props.onClick, "function"); assert.ok(text(btn).includes("还有 2 条 → 后台细节 / 运行记录"));
  btn.props.onClick(); assert.equal(called, 1);
  const noHandler = T.renderOutputChecks(st); const b2 = findNodes(noHandler, n => n.type === "button" && n.props["data-prw-oc-more"] === "outputs")[0]; assert.doesNotThrow(() => b2.props.onClick());
});
