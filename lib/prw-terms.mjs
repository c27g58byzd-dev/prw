// Single source of truth for the disclaimer / first-use terms (version + text + hash).
// Any change to the text or version changes the hash and forces re-consent on every machine.
import crypto from "node:crypto";

export const TERMS_VERSION = "2026-12-28.2";

export const TERMS_PARAGRAPHS = Object.freeze([
  "1. 开发辅助工具：本插件/项目为开发辅助工具，按“现状（as is）”提供，不保证生成内容的准确性、完整性、适用性、结果或任何收益，也不构成法律、金融、投资、税务、医疗等专业建议。",
  "2. 禁止违法用途：不得使用本工具开发、协助或运营违法项目，包括但不限于诈骗、非法集资、洗钱、赌博、恶意软件，以及未取得许可的金融、支付、信贷、证券、保险等受监管业务；发现相关需求应立即停止使用与协助。",
  "3. 用户自行负责：用户对使用本工具形成的方案、代码、部署、交易和运营结果自行负责，包括金融/投资亏损、数据或利润损失、第三方索赔等。措辞不排除法律不得排除的责任（如故意、重大过失等），也不为违法用途兜底。",
  "4. 持牌专业审查：金融、投资等高风险或受监管业务，须自行取得相应许可并咨询持牌专业人士，由用户自行承担合规责任。",
  "5. 非法律意见：以上为产品提示与使用条款草案，不替代律师审阅；正式发布前须由专业人士专业审阅，并按适用法律允许的责任范围为限。",
]);

export function normalizeTermsText(value) {
  return String(value ?? "").normalize("NFC").replace(/\r\n?/g, "\n").trim();
}

/** Canonical text covered by the hash: version + every paragraph, normalized to LF/NFC. */
export function canonicalTermsText(version = TERMS_VERSION, paragraphs = TERMS_PARAGRAPHS) {
  return `${normalizeTermsText(version)}\n\n${paragraphs.map(normalizeTermsText).join("\n\n")}`;
}

export function computeTermsHash(version = TERMS_VERSION, paragraphs = TERMS_PARAGRAPHS) {
  const seed = "dsh-prw-terms\0" + normalizeTermsText(version) + "\0" + canonicalTermsText(version, paragraphs);
  return crypto.createHash("sha256").update(seed, "utf8").digest("hex");
}

export const TERMS_HASH = computeTermsHash();

/** Plain-text rendering used by DISCLAIMER.md / README sections (same source as the UI). */
export function renderDisclaimerText(version = TERMS_VERSION) {
  return [
    "# 免责声明与使用条款",
    "",
    `- 条款版本：${version}`,
    `- 条款 SHA-256：${computeTermsHash(version)}`,
    "",
    ...TERMS_PARAGRAPHS.flatMap(p => [p, ""]),
    "---",
    "本文件为产品提示与使用条款草案，不是法律意见；正式发布前建议由专业法律人员审阅。",
    "",
  ].join("\n");
}
