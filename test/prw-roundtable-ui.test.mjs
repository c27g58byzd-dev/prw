// Roundtable production UI tests (fake React renderer in Node, NOT a real GUI):
// 6 fixed default seats (locked checkboxes, no remove), host Lead row, custom seats (enable/disable/remove),
// real roundtable records only (no fake progress), honest corrupt/read-only/error states, no old seat names.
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
await import(new URL("../client.js?rt-ui-test=" + Date.now(), import.meta.url).href);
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
const text = (node) => textOf(node).join("");
function find(node, pred, out = []) { if (!node || typeof node !== "object") return out; if (Array.isArray(node)) { node.forEach(n => find(n, pred, out)); return out; } if (pred(node)) out.push(node); find(node.props?.children, pred, out); return out; }
const byAttr = (tree, attr) => find(tree, n => n.props && n.props[attr] !== undefined)[0];

const OLD_TERMS = /红蓝|蓝方|红方|蓝红|蓝\/红|红\/蓝|蓝、红/;
const FORBIDDEN_FAKE = /已提交方案 v2|9 项 \/ 4 并行组|第 2 轮已冻结|已核对安全边界|已给出成本视角|已补充用户场景|已拆分|演示|恢复默认席位/;

const DEF = [
  ["proposal", "方案席", "方案起草 / 回应质疑 / 修订"],
  ["safety", "安全", "安全边界 / 合规风险"],
  ["user", "用户视角", "用户体验 / 使用场景"],
  ["challenge", "质疑席", "独立质疑"],
  ["split", "任务划分席", "任务拆分"],
  ["cost", "成本", "成本 / 资源与时效 / 最小可实现动作审查（压轴）"],
];
const defaultSeat = ([id, name, angle]) => ({ id, name, angle, desc: name + "的职责说明", prompt: name + "的提示词说明，用于圆桌讨论", kind: "default", fixed: true, enabled: true, removable: false, toggleable: false });
const customSeat = (over = {}) => ({ id: "custom-11111111", name: "法务", angle: "合规边界", desc: "自定义席位 · 角度：合规边界", prompt: "只从本席（法务：合规边界）视角充分提出有证据的意见，不替其他席位权衡；不替代任何默认席位职责；按成本席要求提交不可再精简证据。", effectivePrompt: "只从本席（法务：合规边界）视角充分提出有证据的意见，不替其他席位权衡；不替代任何默认席位职责；按成本席要求提交不可再精简证据。", kind: "custom", fixed: false, enabled: true, removable: true, toggleable: true, createdAt: "T1", updatedAt: "T1", ...over });
function seatsView(over = {}) {
  const custom = over.custom || [];
  // Production contract: custom seats insert before cost (cost is always the last default).
  const seats = [...DEF.filter(([id]) => id !== "cost").map(defaultSeat), ...custom, ...DEF.filter(([id]) => id === "cost").map(defaultSeat)];
  const customEnabled = custom.filter(c => c.enabled === true).length;
  const base = {
    ok: true, schemaVersion: 1, id: "demo", rootKey: "root", writable: true,
    host: { name: "Lead", role: "主持人", note: "负责控流程、记录异议与回应、确认三条件（质疑席无新成立异议 + 成本席问题全部闭环 + 所有保留提议有不可再精简证据）后收口冻结（不替代方案席起草，不负责挑错）" },
    seats, counts: { default: 6, customTotal: custom.length, customEnabled, active: 6 + customEnabled },
    activeSeatIds: [...DEF.filter(([id]) => id !== "cost").map(x => x[0]), ...custom.filter(c => c.enabled === true).map(c => c.id), "cost"],
    revision: 1, updatedAt: "T1", status: "ok", error: null, limits: { maxCustom: 12, nameMax: 30, angleMax: 80, promptMax: 600 },
    roundtable: { status: "missing", current: null, frozenRounds: [], warnings: [], missingDefaultSeats: [] },
  };
  return Object.assign(base, over.top || {});
}
function pageModel(over = {}) {
  const model = {
    seats: "seats" in over ? over.seats : seatsView(over),
    selected: "selected" in over ? over.selected : "demo",
    loading: over.loading === true, error: over.error || "", notice: over.notice || "", msg: over.msg || "", busy: over.busy === true,
    form: over.form || { open: false, name: "", angle: "", prompt: "" },
    onToggleForm() {}, onFormChange() {}, onCancelForm() {}, onAddSeat() {}, onToggleSeat() {}, onRemoveSeat() {}, ...(over.handlers || {}),
  };
  return model;
}
const render = (over = {}) => T.renderRoundtablePage(pageModel(over));
const cardIds = (tree) => find(tree, n => n.props && n.props["data-rt-card"]).map(n => n.props["data-rt-card"]);
const checkOf = (tree, id) => find(tree, n => n.type === "input" && n.props && n.props["data-rt-check"] === id)[0];
const removeOf = (tree, id) => find(tree, n => n.type === "button" && n.props && n.props["data-rt-remove"] === id)[0];
const statusOf = (tree, id) => find(tree, n => n.props && n.props["data-rt-status"] === id)[0];

test("default view: 6 fixed seats in order (locked checkboxes, no remove buttons), host Lead row, summary/hint, no fake data / old names", () => {
  const tree = render();
  assert.equal(tree.props["data-prw-page"], "roundtable");
  assert.deepEqual(cardIds(tree), ["proposal", "safety", "user", "challenge", "split", "cost"]);
  for (const [id, name] of DEF) {
    const cb = checkOf(tree, id);
    assert.ok(cb, id + " checkbox"); assert.equal(cb.props.type, "checkbox"); assert.equal(cb.props.checked, true); assert.equal(cb.props.disabled, true, "default seat checkbox is locked/disabled");
    assert.equal(removeOf(tree, id), undefined, "default seat has no remove button");
    assert.equal(statusOf(tree, id).props.children, "固定参与");
    const card = find(tree, n => n.props && n.props["data-rt-card"] === id)[0];
    const ct = text(card); assert.ok(ct.includes(name)); assert.ok(ct.includes("默认 · 固定")); assert.ok(!ct.includes("角度："), "angle/prompt folded out of the visible seat card");
  }
  const host = byAttr(tree, "data-rt-host");
  assert.ok(text(host).includes("主持人：Lead")); assert.ok(text(host).includes("不替代方案席起草")); assert.ok(text(host).includes("不负责挑错"));
  // long descriptions live in the default-collapsed notes (still reachable)
  const rtNotes = find(tree, n => n.props && n.props["data-prw-rt-notes"] === "true")[0];
  assert.ok(rtNotes && rtNotes.type === "details" && rtNotes.props.open !== true, "roundtable notes default-collapsed");
  assert.ok(text(rtNotes).includes("角度：") && text(rtNotes).includes("发言顺序：") && text(rtNotes).includes("冻结条件（硬门槛）：") && text(rtNotes).includes("已选择 6 席参与下一轮圆桌"));
  const summary = text(byAttr(tree, "data-rt-summary"));
  assert.ok(summary.includes("已选择 6 席参与下一轮圆桌"), summary); assert.ok(summary.includes("成本压轴"), summary); assert.ok(summary.includes("主持人 Lead")); assert.ok(summary.includes("尚无圆桌记录（待命）"));
  assert.ok(text(tree).includes("成本压轴"), "hint mentions cost 压轴"); assert.ok(text(tree).includes("主持人由 Lead 兼任，不占默认席位")); assert.ok(text(tree).includes("自定义席位可新增、停用或移除（排在成本席之前）"));
  assert.ok(text(tree).includes("尚无圆桌记录（待命）"));
  const order = text(byAttr(tree, "data-rt-order"));
  assert.ok(order.includes("发言顺序：") && order.includes("方案席 → 安全 → 用户视角 → 质疑席 → 任务划分席 → 成本席（压轴·最小可实现动作审查） → 被点名席位回应/修订 → 下一轮；自定义席位排在成本席之前。"), "rev.4 order block: " + order);
  const gate = text(byAttr(tree, "data-rt-freeze-gate"));
  assert.ok(gate.includes("冻结条件（硬门槛）：") && gate.includes("质疑席提不出新的成立异议 + 成本席的最小可实现动作问题全部闭环 + 各席所有保留提议都有“不可再精简证据”（无证据不进入冻结稿；例外须用户明确同意）。"), "rev.4 freeze gate: " + gate);
  assert.ok(text(tree).includes("各席只从本席视角充分发言，不替其他席位权衡"), "head carries rev.4 own-perspective wording");
  assert.ok(text(tree).includes("质疑席无新异议且成本席问题全部闭环、所有保留提议最小性证据齐全才冻结"), "head carries rev.4 freeze wording");
  const all = text(tree);
  assert.ok(!OLD_TERMS.test(all), "no old seat names: " + (all.match(OLD_TERMS) || []).join(","));
  assert.ok(!FORBIDDEN_FAKE.test(all), "no demo fake data: " + (all.match(FORBIDDEN_FAKE) || []).join(","));
  assert.equal(byAttr(tree, "data-rt-add").props.disabled, false, "editable view: add button enabled");
  assert.equal(byAttr(tree, "data-rt-form").props["data-rt-form"], "closed", "form starts collapsed");
  assert.equal(checkOf(tree, "proposal").props.disabled, true);
  assert.equal(checkOf(tree, "safety").props.disabled, true);
});

test("custom seats: tags, checked/enabled checkboxes, status, remove buttons with real handlers; defaults stay fixed", () => {
  const calls = [];
  const legal = customSeat();
  const off = customSeat({ id: "custom-22222222", name: "运维", angle: "可运维性", enabled: false });
  const tree = render({ custom: [legal, off], handlers: { onToggleSeat: (id, en) => calls.push(["toggle", id, en]), onRemoveSeat: (id) => calls.push(["remove", id]) } });
  assert.deepEqual(cardIds(tree), ["proposal", "safety", "user", "challenge", "split", "cost", legal.id, off.id], "6 default seats sit in the folded default group; custom seats render separately (visible)");
  // default seats: one default-collapsed group with a "默认席位（6）" summary; click to expand shows the 6 rows
  const grp = find(tree, n => n.props && n.props["data-rt-default-group"] === "true")[0];
  assert.ok(grp && grp.type === "details" && grp.props.open !== true, "default seats group is a default-collapsed details");
  const grpSummary = find(grp, n => n.type === "summary")[0];
  assert.ok(grpSummary && text(grpSummary).includes("默认席位（6）"), "default seats summary names the count");
  assert.equal(find(grp, n => n.props && n.props["data-rt-card"]).length, 6, "all 6 default seat cards live inside the collapsed group");
  const customList = find(tree, n => n.props && n.props["data-rt-seat-list"] === "custom")[0];
  assert.ok(customList, "custom seats have their own visible list outside the default group");
  assert.ok(text(customList).includes("法务") && text(customList).includes("运维"), "custom seats stay visible");
  assert.equal(find(customList, n => n.props && n.props["data-rt-card"] && ["proposal", "safety", "user", "challenge", "split", "cost"].includes(n.props["data-rt-card"])).length, 0, "no default seat leaks into the custom list");
  const summary = text(byAttr(tree, "data-rt-summary"));
  assert.ok(summary.includes("已选择 7 席参与下一轮圆桌") && summary.includes("自定义 1 席"), summary);
  // enabled custom
  const cbOn = checkOf(tree, legal.id);
  assert.equal(cbOn.props.checked, true); assert.equal(cbOn.props.disabled, false); assert.equal(typeof cbOn.props.onChange, "function");
  cbOn.props.onChange({ target: { checked: false } });
  assert.deepEqual(calls[0], ["toggle", legal.id, false], "toggle handler receives (id, checked)");
  // disabled custom
  const cbOff = checkOf(tree, off.id);
  assert.equal(cbOff.props.checked, false); assert.equal(cbOff.props.disabled, false);
  cbOff.props.onChange({ target: { checked: true } });
  assert.deepEqual(calls[1], ["toggle", off.id, true]);
  assert.equal(statusOf(tree, legal.id).props.children, "下一轮参与");
  assert.ok(text(statusOf(tree, off.id)).includes("已停用 · 不参与下一轮"));
  // remove buttons: custom only
  const rmLegal = removeOf(tree, legal.id);
  assert.ok(rmLegal); assert.equal(rmLegal.props["aria-label"], "移除席位 法务"); assert.equal(rmLegal.props.disabled, false);
  rmLegal.props.onClick(); assert.deepEqual(calls[2], ["remove", legal.id]);
  assert.ok(removeOf(tree, off.id));
  for (const [id] of DEF) assert.equal(removeOf(tree, id), undefined, "default " + id + " has no remove button");
  const customCard = text(find(tree, n => n.props && n.props["data-rt-card"] === legal.id)[0]);
  assert.ok(customCard.includes("自定义")); assert.ok(!customCard.includes("提示词：") && !customCard.includes("只从本席"), "prompt folded out of the visible seat card");
  const rtNotes = find(tree, n => n.props && n.props["data-prw-rt-notes"] === "true")[0];
  assert.ok(text(rtNotes).includes("合规边界") && text(rtNotes).includes("提示词："), "custom seat angle/prompt available in folded notes");
  // default onChange attempt never triggers our toggle handler (fixed)
  checkOf(tree, "proposal").props.onChange({ target: { checked: false } });
  assert.equal(calls.length, 3, "default seat toggle is ignored");
});

test("real roundtable records: current round snapshot/records + frozen rounds are rendered from the view; missing round => 待命, no fabrication", () => {
  const legal = customSeat();
  const rt = {
    status: "ok",
    current: { round: 2, status: "open", seats: [...DEF.filter(([id]) => id !== "cost").map(x => x[0]), legal.id, "cost"], records: [
      { seatId: "proposal", kind: "proposal", summary: "提交方案 A", evidence: "PLAN.md", at: "T1" },
      { seatId: legal.id, kind: "objection", summary: "合规疑问", evidence: "", at: "T2" },
      { seatId: "challenge", kind: "mystery", summary: "说明文字" },
    ] },
    frozenRounds: [{ round: 1, frozenAt: "T0", planFile: "PLAN-FROZEN.md", participants: [...DEF.map(x => x[0])], noNewObjections: true }],
    warnings: [], missingDefaultSeats: [],
  };
  const tree = render({ custom: [legal], top: { roundtable: rt } });
  const round = text(byAttr(tree, "data-rt-round"));
  assert.ok(round.includes("本轮圆桌 · 第 2 轮"), round);
  assert.ok(round.includes("进行中"));
  assert.ok(round.includes("本轮参与 7 席（开场快照）：方案席、安全、用户视角、质疑席、任务划分席、法务、成本"), round);
  const rows = find(tree, n => n.props && n.props["data-rt-log-row"] !== undefined);
  assert.equal(rows.length, 3);
  assert.ok(text(rows[0]).includes("方案：提交方案 A") && text(rows[0]).includes("证据：PLAN.md") && text(rows[0]).includes("T1"));
  assert.ok(text(rows[1]).includes("法务") && text(rows[1]).includes("异议：合规疑问"));
  assert.ok(text(rows[2]).includes("说明：说明文字"), "unknown kind normalizes to 说明 label");
  assert.ok(round.includes("冻结记录") && round.includes("第 1 轮 · 已冻结 · PLAN-FROZEN.md · 参与 6 席：方案席、安全、用户视角、质疑席、任务划分席、成本 · T0"));
  assert.ok(text(byAttr(tree, "data-rt-summary")).includes("本轮第 2 轮（进行中）"));
  // current round frozen pill
  const frozenView = render({ custom: [legal], top: { roundtable: { ...rt, current: { ...rt.current, status: "frozen" } } } });
  assert.equal(byAttr(frozenView, "data-rt-round-status").props.children, "已冻结");
  // no roundtable log at all => honest 待命 text; no rows/fake status
  const none = render();
  assert.equal(find(none, n => n.props && n.props["data-rt-log-row"]).length, 0);
  assert.ok(text(byAttr(none, "data-rt-round")).includes("尚无圆桌记录（待命）"));
  // current round with zero records => honest empty text
  const empty = render({ top: { roundtable: { status: "ok", current: { round: 1, status: "open", seats: [...DEF.map(x => x[0])], records: [] }, frozenRounds: [], warnings: [], missingDefaultSeats: [] } } });
  assert.ok(text(byAttr(empty, "data-rt-round")).includes("本轮尚无席位记录（待命）"));
});

test("next-round seats vs current-round snapshot are shown separately; missing default ids in the snapshot warn without fabricating; corrupt log warns", () => {
  const legal = customSeat({ enabled: false });
  const rt = {
    status: "ok",
    current: { round: 3, status: "open", seats: ["proposal", "safety", "cost", "user", "split", legal.id], records: [{ seatId: legal.id, kind: "note", summary: "本轮法务意见" }] },
    frozenRounds: [], warnings: ["missing_default_seats:3:challenge"], missingDefaultSeats: ["challenge"],
  };
  const tree = render({ custom: [legal], top: { roundtable: rt } });
  const summary = text(byAttr(tree, "data-rt-summary"));
  assert.ok(summary.includes("已选择 6 席参与下一轮圆桌"), "next round excludes the disabled custom seat");
  assert.ok(summary.includes("本轮第 3 轮"));
  const curSeats = text(byAttr(tree, "data-rt-current-seats"));
  assert.ok(curSeats.includes("本轮参与 6 席（开场快照）：方案席、安全、成本、用户视角、任务划分席、法务"), curSeats);
  assert.ok(!curSeats.includes("质疑席"), "snapshot line must not fabricate the missing default");
  const warn = text(byAttr(tree, "data-rt-missing-defaults"));
  assert.ok(warn.includes("本轮参与快照缺少默认席：质疑席") && warn.includes("不补造"));
  assert.ok(text(byAttr(tree, "data-rt-round")).includes("说明：本轮法务意见"), "record from a seat that is now disabled still renders");
  // corrupt log: honest message, no rows/frozen rows
  const corruptLog = render({ top: { roundtable: { status: "corrupt", current: null, frozenRounds: [], warnings: [], missingDefaultSeats: [] } } });
  const ct = text(byAttr(corruptLog, "data-rt-log-corrupt"));
  assert.ok(ct.includes("圆桌记录暂不可读（文件损坏）；不显示任何进度。"));
  assert.equal(find(corruptLog, n => n.props && n.props["data-rt-log-row"]).length, 0);
});

test("corrupt seats config: defaults-only fallback + warning; summary never claims “已选择”; controls disabled", () => {
  const corrupt = seatsView({ top: { status: "corrupt", error: "席位配置损坏，仅使用默认 6 席（自定义席位不可用，写入已阻止）" } });
  corrupt.seats = corrupt.seats.filter(s => s.kind === "default");
  corrupt.counts = { default: 6, customTotal: 0, customEnabled: 0, active: 6 };
  const tree = render({ seats: corrupt });
  const summary = text(byAttr(tree, "data-rt-summary"));
  assert.ok(summary.includes("席位配置损坏：仅默认 6 席固定（不可移除/停用） · 主持人 Lead"), summary);
  assert.ok(!summary.includes("已选择"), "corrupt summary must not claim seats are selected for next round");
  assert.ok(text(byAttr(tree, "data-rt-warning")).includes("席位配置损坏：仅显示默认 6 席（无损回退）；自定义席位暂不可用，写入已阻止；请修复或删除 roundtable/seats.json 后重试。"));
  assert.deepEqual(cardIds(tree), ["proposal", "safety", "user", "challenge", "split", "cost"]);
  for (const [id] of DEF) { assert.equal(checkOf(tree, id).props.disabled, true); assert.equal(removeOf(tree, id), undefined); }
  assert.equal(byAttr(tree, "data-rt-add").props.disabled, true, "add button disabled while corrupt");
  assert.equal(byAttr(tree, "data-rt-add-submit").props.disabled, true, "submit disabled while corrupt");
});

test("read-only child view, busy, notice/error/form messages and honest unavailable/unselected/loading states", () => {
  const legal = customSeat();
  const ro = render({ custom: [legal], top: { writable: false } });
  assert.ok(text(byAttr(ro, "data-rt-readonly")).includes("当前会话为只读（子会话），仅可查看席位配置；修改请在 Lead 根会话操作。"));
  assert.equal(checkOf(ro, legal.id).props.disabled, true); assert.equal(removeOf(ro, legal.id).props.disabled, true);
  assert.equal(byAttr(ro, "data-rt-add").props.disabled, true); assert.equal(byAttr(ro, "data-rt-add-submit").props.disabled, true);
  assert.ok(text(byAttr(ro, "data-rt-summary")).includes("已选择 7 席参与下一轮圆桌"), "read-only still shows real counts");
  // busy
  const busy = render({ custom: [legal], busy: true, notice: "已添加席位：法务（下一轮生效）", error: "", msg: "请填写席位名称和角度/关注点。", form: { open: true, name: "x", angle: "", prompt: "" } });
  assert.equal(checkOf(busy, legal.id).props.disabled, true); assert.equal(removeOf(busy, legal.id).props.disabled, true);
  assert.equal(byAttr(busy, "data-rt-add").props.disabled, true); assert.equal(byAttr(busy, "data-rt-add-submit").props.disabled, true);
  assert.equal(byAttr(busy, "data-rt-add-submit").props.children, "提交中…");
  assert.ok(text(byAttr(busy, "data-rt-notice")).includes("已添加席位：法务（下一轮生效）"));
  assert.ok(text(byAttr(busy, "data-rt-form-msg")).includes("请填写席位名称和角度/关注点。"));
  // action error box
  const err = render({ error: "已有同名席位，请换一个名称。" });
  assert.ok(text(byAttr(err, "data-rt-error")).includes("已有同名席位，请换一个名称。"));
  // add form fields / limits / callbacks
  const calls = [];
  const formTree = render({ form: { open: true, name: "法务", angle: "合规边界", prompt: "关注合规" }, handlers: { onFormChange: (p) => calls.push(["change", p]), onCancelForm: () => calls.push(["cancel"]), onAddSeat: () => calls.push(["add"]), onToggleForm: () => calls.push(["toggle-form"]) } });
  const form = byAttr(formTree, "data-rt-form");
  assert.equal(form.props["data-rt-form"], "open"); assert.notEqual(form.props.style.display, "none"); assert.equal(form.props.role, "form");
  const name = byAttr(formTree, "data-rt-name"), angle = byAttr(formTree, "data-rt-angle"), prompt = byAttr(formTree, "data-rt-prompt");
  assert.equal(name.props.value, "法务"); assert.equal(name.props.maxLength, 30); assert.equal(angle.props.value, "合规边界"); assert.equal(angle.props.maxLength, 80); assert.equal(prompt.props.value, "关注合规"); assert.equal(prompt.props.maxLength, 600);
  name.props.onChange({ target: { value: "法务2" } }); angle.props.onChange({ target: { value: "a" } }); prompt.props.onChange({ target: { value: "p" } });
  byAttr(formTree, "data-rt-add-cancel").props.onClick(); byAttr(formTree, "data-rt-add-submit").props.onClick(); byAttr(formTree, "data-rt-add").props.onClick();
  assert.deepEqual(calls, [["change", { name: "法务2" }], ["change", { angle: "a" }], ["change", { prompt: "p" }], ["cancel"], ["add"], ["toggle-form"]]);
  // collapsed form is hidden
  assert.equal(byAttr(render(), "data-rt-form").props.style.display, "none");
  assert.equal(byAttr(render(), "data-rt-form").props["data-rt-form"], "closed");
  // unselected / loading / unavailable
  const none = render({ selected: "" });
  assert.ok(text(none).includes("请先在「项目进度」选择一个项目（圆桌席位按任务保存）。"));
  assert.equal(cardIds(none).length, 0);
  assert.ok(text(render({ seats: null, loading: true })).includes("加载中…"));
  const bad = render({ seats: { ok: false, error: "boom" } });
  assert.ok(text(byAttr(bad, "data-rt-error")).includes("席位配置暂不可用：boom"));
  assert.equal(cardIds(bad).length, 0, "unavailable view shows no fake seats");
});

test("static source: 4-tab order incl 圆桌 (no board), real endpoints, no old names / demo data / demo controls / new timers", () => {
  assert.deepEqual(T.TABS.map(t => T.makeT("zh")(t.key)), ["项目进度", "圆桌", "证据池", "设置"]);
  assert.deepEqual(T.TABS.map(t => T.makeT("en")(t.key)), ["Project progress", "Roundtable", "Evidence pool", "Settings"]);
  assert.equal(T.TABS.map(t => t.id).join(","), "project,roundtable,evidence,settings");
  assert.ok(!T.TABS.some(t => t.id === "board"), "board tab removed");
  for (const k of ["/api/prw-progress/roundtable-seats", "getSeats", "seatAction", "renderRoundtablePage"]) assert.ok(SOURCE.includes(k), "client.js uses " + k);
  assert.equal(typeof T.renderRoundtablePage, "function");
  assert.equal(T.RT_HOST_FALLBACK.name, "Lead");
  assert.equal(T.makeT("zh")(T.SEAT_KIND_LABEL.proposal), "方案"); assert.equal(T.makeT("zh")(T.SEAT_KIND_LABEL.objection), "异议"); assert.equal(T.makeT("zh")(T.SEAT_KIND_LABEL.note), "说明");
  assert.equal(T.makeT("en")(T.SEAT_KIND_LABEL.proposal), "Proposal"); assert.equal(T.makeT("en")(T.SEAT_KIND_LABEL.cost_question), "Cost review");
  // current UI source must not carry old seat names (comments included)
  const m = SOURCE.match(OLD_TERMS);
  assert.equal(m, null, "client.js contains old seat wording: " + (m ? m[0] : ""));
  for (const k of ["已提交方案 v2", "9 项 / 4 并行组", "第 2 轮已冻结", "data-rt-restore", "恢复默认席位", "action: 'update'", 'action: "update"', "演示场景", "模拟复验"]) assert.ok(!SOURCE.includes(k), "client.js must not contain demo/out-of-scope token: " + k);
  for (const k of ["data-rt-order", "data-rt-freeze-gate", "发言顺序：", "冻结条件（硬门槛）：", "只从本席视角充分发言，不替其他席位权衡"]) assert.ok(SOURCE.includes(k), "client.js carries rev.4 production UI: " + k);
  for (const k of ["蓝方", "红方", "红蓝", "蓝红"]) assert.ok(!SOURCE.includes(k), "client.js must not contain old-glossary token: " + k);
  assert.equal((SOURCE.match(/setInterval\(/g) || []).length, 1, "only the existing 5s polling interval");
  assert.equal((SOURCE.match(/setTimeout\(/g) || []).length, 1, "only the existing openRunLog focus timer");
  assert.equal((SOURCE.match(/localStorage\./g) || []).length, 2);
  assert.ok(!SOURCE.includes("dangerouslySetInnerHTML"));
  assert.ok(!SOURCE.includes("innerHTML"), "no raw innerHTML in the client");
});
