// Board-page QQ user group community card tests (0.4.0-preview.2).
// Loads the real client.js with a fake React (Node, not a real GUI) and checks the
// production renderBoardPage output plus the embedded QR asset bytes, forbidden
// wording across shipped non-test files, and consent/auto-feedback isolation.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { TERMS_VERSION, TERMS_HASH } from "../lib/prw-terms.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(HERE, "..");
const SOURCE = fs.readFileSync(path.join(REPO, "client.js"), "utf8");
const fakeReact = {
  createElement(type, props, ...children) { const merged = { ...(props ?? {}) }; if (children.length === 1) merged.children = children[0]; else if (children.length > 1) merged.children = children; return { type, props: merged }; },
  useState(initial) { return [typeof initial === "function" ? initial() : initial, () => {}]; },
  useEffect() {}, useCallback(fn) { return fn; }, useRef(initial) { return { current: initial }; },
};
const loaded = [];
globalThis.window = { __ModuleLoader__: { load(def) { loaded.push(def); } } };
await import(new URL("../client.js?board-community-test=" + Date.now(), import.meta.url).href);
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
function findNodes(node, pred, out = []) {
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node)) { node.forEach((n) => findNodes(n, pred, out)); return out; }
  if (pred(node)) out.push(node);
  findNodes(node.props?.children, pred, out);
  return out;
}
const childrenOf = (node) => Array.isArray(node?.props?.children) ? node.props.children : [node?.props?.children];

const ASSET_PATH = path.join(REPO, "docs", "assets", "qq-group-799310080.png");
const ASSET = fs.readFileSync(ASSET_PATH);
const ASSET_SHA = "0C8A97733C3C893D6C8E1DE924D40BD3E22752CCD3E374360A7FCC7B0EC71844";
const DATA_URL_PREFIX = "data:image/png;base64,";

function boardModel(messages) {
  const filtered = [{ ts: "t3", code: "ad", reason: "疑似广告 / 推广" }];
  return {
    board: { messages: messages === undefined ? [{ id: "m1", kind: "idea", ts: "2026-12-28T10:00:00+08:00", text: "建议把开关分组再简化。", status: "new" }, { id: "m2", kind: "bug", ts: "t2", text: "证据池链接打不开。", status: "read" }] : messages, filtered },
    boardText: "", boardKind: "idea", boardMsg: null, boardBusy: false,
    onBoardText() {}, onBoardKind() {}, onBoardPost() {}, onBoardStatus() {},
  };
}

test("board page: community card is rendered after the auto-filter log, with exact demo rev.12 content and an accessible QR image", () => {
  for (const messages of [undefined, []]) {
    const tree = T.renderBoardPage(boardModel(messages));
    const t = text(tree);
    for (const k of ["QQ 用户群", "群号 799310080 · 自愿加入", "有问题、想要更新或认识其他用户，可以用手机 QQ 扫码或搜索群号加入。", "群内请勿发送 Token、密码或 API Key。"]) assert.ok(t.includes(k), `board card shows ${k}`);
    // Existing board content is untouched.
    for (const k of ["留言板", "发布留言", "自动过滤记录", "自动过滤 1 条"]) assert.ok(t.includes(k), `existing board content kept: ${k}`);
    assert.ok(t.indexOf("自动过滤记录") < t.indexOf("QQ 用户群"), "community card comes after the auto-filter details");
    const cards = findNodes(tree, (n) => n.props && n.props["data-prw-community-card"] === "true");
    assert.equal(cards.length, 1, "exactly one community card");
    const card = cards[0];
    const kids = childrenOf(tree);
    assert.equal(kids[kids.length - 1], card, "community card is the last child of renderBoardPage");
    const before = kids[kids.length - 2];
    assert.equal(before.type, "details", "auto-filter log details is directly before the card");
    assert.ok(text(before).includes("自动过滤记录"));
    // Card is not an interactive link/button (demo rev.12 only has img+alt).
    assert.equal(findNodes(card, (n) => n.type === "a" || n.type === "button").length, 0);
    // Structure equals the exported pure constructor.
    assert.equal(JSON.stringify(T.renderCommunityCard()), JSON.stringify(card));
    // Title uses a proper heading weight; layout wraps on narrow screens.
    assert.equal(card.props.style.flexWrap, "wrap");
    const left = childrenOf(card)[0];
    const titleRow = childrenOf(left)[0];
    assert.equal(titleRow.props.style.fontWeight, 750);
    assert.ok(text(titleRow).includes("QQ 用户群"));
    assert.ok(text(titleRow).includes("群号 799310080 · 自愿加入"));
    // QR image: accessible alt, 120px, self-contained data URL, no external URL/path.
    const imgs = findNodes(card, (n) => n.type === "img");
    assert.equal(imgs.length, 1);
    const img = imgs[0];
    assert.equal(img.props.alt, "QQ 用户群 799310080 二维码");
    assert.equal(img.props.style.width, "120px");
    assert.equal(img.props.src, T.QQ_GROUP_QR_DATA_URL);
    assert.ok(img.props.src.startsWith(DATA_URL_PREFIX));
    assert.ok(!/^https?:\/\//i.test(img.props.src));
    assert.ok(!img.props.src.includes("docs/assets"));
    assert.equal(T.QQ_GROUP_NUMBER, "799310080");
  }
});

test("board card QR: embedded data URL decodes to the exact docs/assets/qq-group-799310080.png bytes (no truncation/replacement)", () => {
  const url = T.QQ_GROUP_QR_DATA_URL;
  assert.ok(url.startsWith(DATA_URL_PREFIX));
  assert.match(url.slice(DATA_URL_PREFIX.length), /^[A-Za-z0-9+/]+=*$/);
  const decoded = Buffer.from(url.slice(DATA_URL_PREFIX.length), "base64");
  assert.equal(decoded.length, 107261);
  assert.equal(decoded.length, ASSET.length);
  assert.ok(decoded.equals(ASSET), "decoded QR bytes equal the repository asset byte for byte");
  assert.equal(crypto.createHash("sha256").update(decoded).digest("hex").toUpperCase(), ASSET_SHA);
  // PNG signature + IHDR dimensions 477x428.
  assert.deepEqual([...decoded.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.equal(decoded.subarray(12, 16).toString("latin1"), "IHDR");
  assert.equal(decoded.readUInt32BE(16), 477);
  assert.equal(decoded.readUInt32BE(20), 428);
  // client.js really contains the full embedded value (not only the export).
  assert.ok(SOURCE.includes("'" + url + "'"), "client.js embeds the full data URL as a string constant");
});

test("forbidden wording scan: shipped non-test files (package.json.files whitelist + package.json) contain no group-name phrasing or old group labels", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO, "package.json"), "utf8"));
  const forbidden = ["群名", "群名称", "用户交流群", "QQ 群：", "QQ群："];
  const binaryExt = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".tgz", ".woff", ".woff2", ".zip"]);
  const files = ["package.json"];
  const walk = (rel) => {
    const abs = path.join(REPO, rel);
    const st = fs.statSync(abs);
    if (st.isDirectory()) { for (const name of fs.readdirSync(abs)) walk(path.join(rel, name)); return; }
    if (rel === path.join("test") || rel.startsWith("test" + path.sep)) return; // tests hold the forbidden-word constants by design
    if (binaryExt.has(path.extname(rel).toLowerCase())) return;
    files.push(rel);
  };
  for (const entry of pkg.files) walk(entry);
  const scanned = [...new Set(files)];
  // The whitelist must actually cover the release docs and client code.
  for (const must of ["client.js", "README.md", "PREVIEW.md", "CHANGELOG.md", path.join("docs", "COMMUNITY.md"), path.join("docs", "SIDEBAR-V2.md")]) assert.ok(scanned.includes(must), `scan set includes ${must}`);
  assert.ok(!scanned.some((f) => f === "test" || f.startsWith("test" + path.sep)), "test/ is excluded from the scan set");
  const hits = [];
  for (const rel of scanned) {
    const content = fs.readFileSync(path.join(REPO, rel), "utf8");
    for (const word of forbidden) if (content.includes(word)) hits.push(rel + " :: " + word);
  }
  assert.deepEqual(hits, [], "forbidden wording hits: " + hits.join("; "));
});

test("isolation: community card does not enter the consent gate, terms, auto-feedback, board logic, or other host files", () => {
  assert.equal(TERMS_VERSION, "2026-12-28.2");
  assert.equal(TERMS_HASH, "442b10e33f4148e7f5d2a22b7ec0da7cc238ea8e118b5187a8e4256b1755a3a2");
  const required = { status: "required", termsVersion: TERMS_VERSION, termsHash: TERMS_HASH, terms: ["条款一", "条款二"] };
  for (const mode of ["gate", "blocked", "unavailable"]) {
    const consent = mode === "blocked" ? { ...required, status: "declined" } : mode === "unavailable" ? { ...required, status: "error" } : required;
    const tree = T.renderConsentGate({ mode, consent, checked: false, canAccept: false, accepting: false, error: "", onCheck() {}, onAccept() {}, onDecline() {}, onReopen() {}, onReload() {} });
    const t = text(tree);
    assert.ok(!t.includes("799310080") && !t.includes("QQ 用户群"), `consent ${mode} has no community entry`);
  }
  for (const rel of ["index.js", "lib/prw-consent.mjs", "lib/prw-auto-feedback.mjs", "lib/prw-terms.mjs"]) {
    const content = fs.readFileSync(path.join(REPO, rel), "utf8");
    assert.ok(!content.includes("799310080"), `${rel} has no group number`);
    assert.ok(!content.includes("QQ 用户群"), `${rel} has no community card text`);
    assert.ok(!content.includes("data-prw-community-card"), `${rel} has no community card marker`);
  }
  // The card lives in renderCommunityCard/renderBoardPage only; the consent renderer and terms are untouched by it.
  assert.ok(SOURCE.includes("function renderCommunityCard()"));
  assert.ok(SOURCE.includes("renderBoardPage") && SOURCE.includes("renderCommunityCard()"));
});

test("release: package version 0.5.1 (published npm latest and beta, 2026-12-31), docs files whitelist, README/PREVIEW/CHANGELOG version notes and preserved P2 boundaries", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO, "package.json"), "utf8"));
  assert.equal(pkg.version, "0.5.1");
  assert.ok(pkg.files.includes("docs"));
  assert.ok(fs.existsSync(path.join(REPO, "docs", "assets", "qq-group-799310080.png")));
  assert.ok(fs.existsSync(path.join(REPO, "docs", "COMMUNITY.md")));
  const readme = fs.readFileSync(path.join(REPO, "README.md"), "utf8");
  const readmeLines = readme.split(/\r?\n/);
  const readmeTop = readmeLines.find(l => l.startsWith("> **版本区分**"));
  assert.ok(readmeTop, "README top version note present");
  assert.ok(readmeTop.includes("0.5.1"), "README top names the current 0.5.1");
  assert.ok(readmeTop.includes("beta"));
  assert.ok(readmeTop.includes("0.3.0"));
  assert.ok(readmeTop.includes("0.4.0-preview.2"), "README top names published preview.2 as history / old behavior");
  assert.ok(readmeTop.includes("已发布于 npm latest 与 beta") && readmeTop.includes("P2 免费 PRW"), "README top states 0.5.1 is published on npm latest and beta and carries the P2 work");
  assert.ok(readmeTop.includes("生产 client.js UI") && readmeTop.includes("已发布 0.4.0-preview.2 仍为旧行为"));
  assert.ok(readmeTop.includes("0.3.0 是旧 latest 历史"), "README top marks 0.3.0 as the old latest history");
  assert.ok(!readmeTop.includes("尚未发布") && !readmeTop.includes("待发布"), "README top no longer says unpublished/pending");
  assert.ok(!readmeTop.includes("npm latest 仍为 dsh-prw@0.3.0") && !readmeTop.includes("latest 仍为 0.3.0") && !readmeTop.includes("@latest 仍为 0.3.0"), "README top no longer keeps npm latest at 0.3.0");
  assert.ok(readmeTop.includes("不需要 `@beta`"), "README top states @beta is no longer required");
  assert.ok(!readmeTop.includes("0.4.0-preview.1"), "README top does not name preview.1");
  assert.ok(readme.includes("QQ 用户群"));
  assert.ok(readme.includes("799310080"));
  // No other group label in user-facing QQ entry text.
  // Locate the QQ section dynamically (the 0.5.0 summary shifts fixed line slices).
  const readmeLinesQQ = readme.split(/\r?\n/);
  const qqStart = readmeLinesQQ.findIndex(l => l.startsWith("## QQ 用户群"));
  assert.ok(qqStart > 0, "README QQ user group section present");
  const readmeQQ = readmeLinesQQ.slice(qqStart, qqStart + 7).join("\n");
  assert.ok(readmeQQ.includes("QQ 用户群（799310080）"));
  assert.ok(!readmeQQ.includes("用户交流群"));
  const preview = fs.readFileSync(path.join(REPO, "PREVIEW.md"), "utf8");
  const previewLines = preview.split(/\r?\n/);
  assert.ok(previewLines[0].includes("0.5.1"));
  assert.ok(previewLines[2].includes("0.5.1"));
  assert.ok(previewLines[2].includes("beta"));
  assert.ok(previewLines[2].includes("0.3.0"));
  assert.ok(previewLines[2].includes("已发布于 npm latest 与 beta"), "PREVIEW states 0.5.1 is published on npm latest and beta");
  const previewCurrent = preview.slice(0, preview.indexOf("## 历史：0.4.0-preview.3"));
  assert.ok(!previewCurrent.includes("尚未发布") && !previewCurrent.includes("待发布"), "PREVIEW current no longer says unpublished/pending");
  assert.ok(!previewCurrent.includes("npm latest 仍为 0.3.0") && !previewCurrent.includes("latest 仍为 0.3.0") && !previewCurrent.includes("@beta 才是 0.5.0"), "PREVIEW current no longer keeps latest=0.3.0 / @beta-required wording");
  assert.ok(previewCurrent.includes("无需 `@beta`") && previewCurrent.includes("registry.npmmirror.com") && previewCurrent.includes("dsh-prw-0.5.1.tgz"), "PREVIEW current carries the no-proxy install path");
  assert.ok(preview.includes("留言板底部 QQ 用户群社区卡片"));
  assert.ok(preview.includes("799310080"));
  // P2 history: preview.3 was never published and is merged into 0.5.0; published preview.2 remains old behavior.
  assert.ok(preview.includes("0.4.0-preview.3 从未发布 npm"));
  assert.ok(preview.includes("展示兼容") && preview.includes("付费兜底（可能收费）"));
  assert.ok(preview.includes("free_detector_unavailable"));
  assert.ok(!preview.includes("仍未包含（P2-B）"));
  assert.ok(preview.includes("## 历史：0.4.0-preview.2"), "published preview.2 stays as a history section");
  const changelog = fs.readFileSync(path.join(REPO, "CHANGELOG.md"), "utf8");
  const clines = changelog.split(/\r?\n/);
  assert.equal(clines.find((l) => l.startsWith("## ")), "## 0.5.1 — 2026-12-31（已发布 npm latest 与 beta）");
  assert.ok(changelog.includes("2026-12-31") && changelog.includes("0.3.0 是旧 latest 历史"), "CHANGELOG 0.5.1 release status updated to latest+beta");
  assert.ok(!changelog.includes("Unreleased — P2"), "old Unreleased P2 heading replaced by the pending preview.3 entry");
  assert.ok(changelog.includes("## 0.5.0 — 2026-12-30（历史版本；曾发布 npm latest 与 beta，已被 0.5.1 取代）"), "0.5.0 heading is historical");
  assert.ok(changelog.includes("## 0.4.0-preview.2 — preview (beta, 2026-12-28)"), "published preview.2 history preserved");
  assert.ok(changelog.includes("## 0.4.0-preview.3 — 历史预览快照（未发布 npm；已并入 0.5.0）"), "preview.3 is a never-published history snapshot");
  assert.ok(changelog.indexOf("## 0.4.0-preview.2") < changelog.indexOf("## 0.4.0-preview.1"));
  assert.ok(changelog.includes("QQ 用户群") && changelog.includes("799310080"));
  assert.ok(changelog.includes("TERMS_VERSION") && changelog.includes("2026-12-28.2"));
  const sidebar = fs.readFileSync(path.join(REPO, "docs", "SIDEBAR-V2.md"), "utf8");
  assert.ok(sidebar.includes("0.4.0-preview.3"));
  assert.ok(sidebar.includes("0.4.0-preview.2"));
  assert.ok(sidebar.includes("留言板底部社区卡片"));
  assert.ok(!sidebar.includes("0.4.0-preview.1"));
  // docs/COMMUNITY.md stays the existing QQ-entry document.
  const community = fs.readFileSync(path.join(REPO, "docs", "COMMUNITY.md"), "utf8");
  assert.ok(community.includes("QQ 用户群（799310080）"));
  assert.ok(community.includes("assets/qq-group-799310080.png"));
});
