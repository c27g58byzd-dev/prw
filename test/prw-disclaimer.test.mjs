import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { TERMS_VERSION, TERMS_HASH, TERMS_PARAGRAPHS, computeTermsHash } from "../lib/prw-terms.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(REPO, rel), "utf8");
const KEY = ["开发辅助工具", "现状", "不构成法律", "诈骗", "非法集资", "洗钱", "赌博", "恶意软件", "未取得许可", "金融", "支付", "信贷", "证券", "保险", "持牌专业人士", "不排除法律不得排除的责任", "非法律意见", "专业审阅"];

test("DISCLAIMER.md + README are generated from the same terms source and contain all compliance clauses", () => {
  const disclaimer = read("DISCLAIMER.md");
  assert.equal(disclaimer, fs.readFileSync(path.join(REPO, "DISCLAIMER.md"), "utf8"));
  assert.ok(disclaimer.includes(TERMS_VERSION)); assert.ok(disclaimer.includes(TERMS_HASH));
  for (const p of TERMS_PARAGRAPHS) assert.ok(disclaimer.includes(p), "DISCLAIMER contains full paragraph");
  for (const k of KEY) assert.ok(disclaimer.includes(k), `disclaimer has ${k}`);
  const readme = read("README.md");
  assert.ok(readme.includes("## 免责声明与使用条款（草案）"));
  for (const p of TERMS_PARAGRAPHS) assert.ok(readme.includes(p), "README section mirrors terms paragraphs");
  assert.ok(readme.includes(TERMS_HASH));
  assert.ok(readme.includes("不是法律意见"));
  assert.notEqual(computeTermsHash(TERMS_VERSION, [...TERMS_PARAGRAPHS, "x"]), TERMS_HASH);
});

test("PRW + daily actually-loaded instructions carry the disclaimer/prohibition/consent-gate notice", async () => {
  const yaml = read("cordis.patch.yml");
  const [prwPart, dailyPart] = yaml.split("id: preset-daily-mode");
  for (const part of [prwPart, dailyPart]) {
    for (const k of ["免责声明", "as is", "不保证结果", "违法", "诈骗", "洗钱", "赌博", "未取得许可", "持牌专业人士", "不排除法律不得排除的责任", "专业审阅"]) assert.ok(part.includes(k), `persona has ${k}`);
  }
  assert.ok(prwPart.includes("clickwrap consent gate") || prwPart.includes("clickwrap 同意门") || prwPart.includes("同意门"), "PRW persona mentions the consent gate");
  for (const [rel, keys] of [
    ["skills/daily-mode/SKILL.md", ["免责声明", "as is", "违法", "不排除法律不得排除的责任", "持牌专业人士", "专业审阅", "daily-mode 不走 PRW intake/go"]],
    ["skills/multiagent-pipeline/SKILL.md", ["免责声明", "clickwrap 同意门", "违法", "不排除法律不得排除的责任", "持牌专业人士"]],
  ]) {
    const s = read(rel);
    for (const k of keys) assert.ok(s.includes(k), `${rel} includes ${k}`);
  }
  for (const role of ["lead", "pm", "review", "wh"]) {
    const mod = await import(`../lib/prw-roles/${role}.mjs?disclaimer-test=${Date.now()}`);
    const p = mod.default.prompt;
    for (const k of ["DISCLAIMER", "AS IS", "illegal"]) assert.ok(p.includes(k), `${role} prompt includes ${k}`);
    assert.ok(p.includes("not legal") || p.includes("no legal"), `${role} prompt states not legal advice`);
  }
  const agents = process.env.USERPROFILE || process.env.HOME ? path.join(process.env.USERPROFILE || process.env.HOME, ".dsh", "AGENTS.md") : null;
  if (agents && fs.existsSync(agents)) {
    const a = fs.readFileSync(agents, "utf8");
    for (const k of ["免责声明 / 合规", "clickwrap 同意门", "不得排除法律不得排除的责任", "持牌专业人士", "consent.json"]) assert.ok(a.includes(k), `global AGENTS has ${k}`);
  }
});
