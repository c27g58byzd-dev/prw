// First-use clickwrap consent state (host authoritative). Fail-closed on every read/write problem.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { TERMS_VERSION, TERMS_HASH, TERMS_PARAGRAPHS } from "./prw-terms.mjs";
import { nowPlus8 } from "./prw-progress.mjs";
import { parseJsonText } from "./prw-json-compat.mjs";

export const CONSENT_FILE = "consent.json";
export const DECLINED_FILE = "consent-declined.json";

export function defaultPrwHome(env = process.env) {
  const home = env.DSH_HOME && String(env.DSH_HOME).trim() ? String(env.DSH_HOME).trim() : path.join(os.homedir(), ".dsh");
  return path.join(home, "prw");
}

export function atomicWriteJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, file);
}

function readJson(file) {
  let raw;
  try { raw = fs.readFileSync(file, "utf8"); }
  catch (e) { if (e && e.code === "ENOENT") return { state: "missing" }; return { state: "error", code: e?.code || "read_failed" }; }
  // BOM/CRLF/whitespace tolerant; a failure is still "invalid" (fail-closed), never a silent accept.
  const parsed = parseJsonText(raw);
  return parsed.ok ? { state: "ok", value: parsed.value } : { state: "invalid" };
}

function validRecord(r) {
  return Boolean(r && typeof r === "object" && typeof r.version === "string" && typeof r.hash === "string" && typeof r.acceptedAt === "string" && r.acceptedAt.length > 0);
}

/**
 * Evaluate the clickwrap gate.
 * @returns {{status:"accepted"|"required"|"declined"|"outdated"|"invalid"|"error", record?:object, reason?:string}}
 */
export function evaluateConsent({ stateDir = defaultPrwHome(), termsVersion = TERMS_VERSION, termsHash = TERMS_HASH } = {}) {
  try {
    const st = fs.statSync(stateDir);
    if (!st.isDirectory()) return { status: "error", reason: "state_dir_invalid" };
  } catch (e) { if (!e || e.code !== "ENOENT") return { status: "error", reason: "state_dir_unreadable" }; }
  const consent = readJson(path.join(stateDir, CONSENT_FILE));
  if (consent.state === "error") return { status: "error", reason: "consent_read_failed" };
  if (consent.state === "invalid") return { status: "invalid", reason: "consent_corrupt" };
  if (consent.state === "ok") {
    if (!validRecord(consent.value)) return { status: "invalid", reason: "consent_malformed" };
    const r = consent.value;
    if (r.version === termsVersion && r.hash === termsHash) return { status: "accepted", record: { version: r.version, hash: r.hash, acceptedAt: r.acceptedAt } };
    return { status: "outdated", record: { version: r.version, hash: r.hash, acceptedAt: r.acceptedAt } };
  }
  // No accepted record: a current-version decline marker blocks; anything else asks for consent.
  const declined = readJson(path.join(stateDir, DECLINED_FILE));
  if (declined.state === "ok" && declined.value && declined.value.version === termsVersion && declined.value.hash === termsHash) {
    return { status: "declined", reason: "user_declined" };
  }
  return { status: "required" };
}

export function consentIsAccepted(stateDir) {
  try { return evaluateConsent({ stateDir }).status === "accepted"; } catch { return false; }
}

/** Validate + persist an explicit accept. Throws an exposed Error on any validation/write failure. */
export function acceptConsent({ stateDir = defaultPrwHome(), version, hash, checkbox, now = new Date() } = {}) {
  const fail = (msg, code) => { const e = new Error(msg); e.expose = true; e.code = code; throw e; };
  if (checkbox !== true) fail("必须主动勾选“我已阅读并同意”后才能继续", "consent_checkbox_required");
  if (version !== TERMS_VERSION || hash !== TERMS_HASH) fail("条款已更新，请刷新后重新阅读并同意", "consent_terms_mismatch");
  const record = { version: TERMS_VERSION, hash: TERMS_HASH, acceptedAt: nowPlus8(now) };
  try {
    atomicWriteJson(path.join(stateDir, CONSENT_FILE), record);
    try { fs.rmSync(path.join(stateDir, DECLINED_FILE), { force: true }); } catch { /* stale marker is ignored while accepted exists */ }
  } catch (e) {
    const err = new Error("无法保存同意记录（写入失败），功能保持停用");
    err.expose = true; err.code = "consent_write_failed"; err.cause = e;
    throw err;
  }
  return record;
}

/** Persist an explicit decline: remove any accepted record and mark the current version declined. */
export function declineConsent({ stateDir = defaultPrwHome(), now = new Date() } = {}) {
  try {
    fs.mkdirSync(stateDir, { recursive: true });
    try { fs.rmSync(path.join(stateDir, CONSENT_FILE), { force: true }); } catch { /* ignore */ }
    atomicWriteJson(path.join(stateDir, DECLINED_FILE), { version: TERMS_VERSION, hash: TERMS_HASH, declinedAt: nowPlus8(now) });
  } catch (e) {
    const err = new Error("无法保存拒绝记录；功能保持停用");
    err.expose = true; err.code = "consent_write_failed"; err.cause = e;
    throw err;
  }
  return { declined: true };
}

/** Safe view for the consent API/UI (never reveals anything beyond public terms + own record). */
export function consentView(stateDir = defaultPrwHome()) {
  const s = evaluateConsent({ stateDir });
  return {
    status: s.status,
    termsVersion: TERMS_VERSION,
    termsHash: TERMS_HASH,
    terms: TERMS_PARAGRAPHS,
    consent: s.status === "accepted" ? s.record : null,
  };
}
