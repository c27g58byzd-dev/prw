// Local message board: deterministic host-side filtering + append-only local storage.
// Blocked messages NEVER store the raw text; only {ts, code, reason} go to filtered.jsonl.
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { nowPlus8 } from "./prw-progress.mjs";

export const BOARD_KINDS = Object.freeze(["idea", "bug", "question"]);
export const BOARD_STATUSES = Object.freeze(["new", "read", "done"]);

const SECRET_PATTERNS = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
  /\bsk-[A-Za-z0-9_-]{12,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/,
  /\bnpm_[A-Za-z0-9]{20,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{16,}\b/,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{20,}/i,
  /\b(?:api[_-]?key|access[_-]?token|auth[_-]?token|password|passwd|secret)\s*[:=]\s*\S{6,}/i,
];

const PROMO_PATTERNS = [
  /加(?:我)?微信/, /加[vV][vV]?号?/, /刷单/, /返利/, /免费领取/, /点击领取/, /代充/, /代练/,
  /内部渠道/, /私信领取/, /兼职日结/, /扫码(?:领取|进群|加)/, /QQ群\s*[:：]?\s*\d{5,}/,
];

function normalizeText(text) {
  return String(text ?? "").replace(/\r\n?/g, "\n").normalize("NFC").trim();
}
export function normalizeForDuplicate(text) {
  return normalizeText(text).toLowerCase().replace(/\s+/g, " ").trim();
}

/** Deterministic local filter. existingTexts = already published raw texts. */
export function filterBoardMessage(text, { existingTexts = [] } = {}) {
  const t = normalizeText(text);
  if (t.length < 2) return { ok: false, code: "too_short", reason: "太短：至少写 2 个字" };
  if (t.length > 800) return { ok: false, code: "too_long", reason: "太长：请压缩到 800 字以内" };
  if (SECRET_PATTERNS.some(re => re.test(t))) return { ok: false, code: "secret", reason: "疑似包含密钥 / 凭据，请删掉后再发" };
  if (PROMO_PATTERNS.some(re => re.test(t))) return { ok: false, code: "ad", reason: "疑似广告 / 推广" };
  if (/(.)\1{7,}/u.test(t)) return { ok: false, code: "spam", reason: "疑似灌水（重复字符）" };
  if (/(.{2,6})\1{4,}/u.test(t)) return { ok: false, code: "spam", reason: "疑似灌水（重复片段）" };
  if (t.length >= 24) {
    const uniq = new Set([...t.replace(/\s+/g, "")]).size;
    if (uniq / t.replace(/\s+/g, "").length < 0.18) return { ok: false, code: "spam", reason: "疑似灌水（重复度过高）" };
  }
  const norm = normalizeForDuplicate(t);
  if (existingTexts.some(x => normalizeForDuplicate(x) === norm)) return { ok: false, code: "duplicate", reason: "重复留言" };
  return { ok: true };
}

export class BoardStore {
  constructor(workspaceDir, { now = () => nowPlus8() } = {}) {
    this.dir = path.join(path.resolve(workspaceDir), ".dsh", "prw-board");
    this.messagesFile = path.join(this.dir, "messages.jsonl");
    this.filteredFile = path.join(this.dir, "filtered.jsonl");
    this.now = now;
  }

  _readLines(file) {
    let raw;
    try { raw = fs.readFileSync(file, "utf8"); } catch (e) { if (e && e.code === "ENOENT") return []; throw e; }
    const out = [];
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try { out.push(JSON.parse(line)); } catch { /* skip malformed line, never crash the board */ }
    }
    return out;
  }

  read() {
    const events = this._readLines(this.messagesFile);
    const byId = new Map();
    const order = [];
    for (const ev of events) {
      if (!ev || typeof ev !== "object") continue;
      if (ev.type === "message" && ev.id) {
        if (!byId.has(ev.id)) order.push(ev.id);
        byId.set(ev.id, { id: ev.id, ts: ev.ts, kind: BOARD_KINDS.includes(ev.kind) ? ev.kind : "idea", text: String(ev.text ?? ""), status: BOARD_STATUSES.includes(ev.status) ? ev.status : "new" });
      } else if (ev.type === "status" && ev.id && byId.has(ev.id) && BOARD_STATUSES.includes(ev.status)) {
        byId.get(ev.id).status = ev.status;
      }
    }
    const messages = order.map(id => byId.get(id)).reverse(); // newest first
    const filtered = this._readLines(this.filteredFile).filter(e => e && typeof e === "object").map(e => ({ ts: e.ts, code: e.code, reason: e.reason }));
    return { messages, filtered };
  }

  post({ kind = "idea", text } = {}) {
    const k = BOARD_KINDS.includes(kind) ? kind : "idea";
    const raw = normalizeText(text);
    const existing = this.read().messages.map(m => m.text);
    const verdict = filterBoardMessage(raw, { existingTexts: existing });
    fs.mkdirSync(this.dir, { recursive: true });
    const ts = this.now();
    if (!verdict.ok) {
      fs.appendFileSync(this.filteredFile, JSON.stringify({ ts, code: verdict.code, reason: verdict.reason }) + "\n", "utf8");
      return { ok: false, code: verdict.code, reason: verdict.reason };
    }
    const message = { type: "message", id: randomUUID(), ts, kind: k, text: raw, status: "new" };
    fs.appendFileSync(this.messagesFile, JSON.stringify(message) + "\n", "utf8");
    return { ok: true, message: { id: message.id, ts, kind: k, text: raw, status: "new" } };
  }

  setStatus(id, status) {
    if (typeof id !== "string" || !id) throw Object.assign(new Error("id required"), { expose: true });
    if (!BOARD_STATUSES.includes(status)) throw Object.assign(new Error("invalid status"), { expose: true });
    const found = this.read().messages.some(m => m.id === id);
    if (!found) throw Object.assign(new Error("message not found"), { expose: true });
    fs.mkdirSync(this.dir, { recursive: true });
    fs.appendFileSync(this.messagesFile, JSON.stringify({ type: "status", id, status, ts: this.now() }) + "\n", "utf8");
    return this.read();
  }
}
