// Auto-upload feedback to GitHub Issues (label auto-feedback) with single-flight, atomic state,
// strict privacy DTO, dedupe/rate-limit/backoff, unknown-outcome reconciliation and label verification.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import {
  AUTO_FEEDBACK_LABEL as LABEL, GITHUB_REPO as REPO, GITHUB_API as API,
  MODULE_LABELS, KIND_LABELS, buildAutoFeedbackPayload, renderAutoFeedbackBody,
  loadOrCreateSalt, scrubToken, isManualSubmissionId,
} from "./prw-auto-feedback.mjs";
import { defaultPrwHome, evaluateConsent, atomicWriteJson } from "./prw-consent.mjs";
import { nowPlus8 } from "./prw-progress.mjs";
import { parseJsonText } from "./prw-json-compat.mjs";

export const HOUR_WINDOW_MS = 60 * 60 * 1000;
export const DAY_WINDOW_MS = 24 * HOUR_WINDOW_MS;
export const HOURLY_POST_LIMIT = 6;
export const DAILY_POST_LIMIT = 30;
export const DEDUPE_MS = DAY_WINDOW_MS;
export const REPOST_COOLDOWN_MS = DAY_WINDOW_MS;
export const MAX_RATE_RETRIES = 5;
export const MAX_LABEL_RETRIES = 5;
const ISSUE_URL_RE = new RegExp(`^https://github\\.com/${REPO.replace("/", "\\/")}/issues/\\d+$`);

/** Read a single-token file without ever exposing its value. Returns null on any doubt. */
export function readTokenFile(file) {
  try {
    const raw = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "").trim();
    if (!raw) return null;
    const lines = raw.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    if (lines.length !== 1) return null;
    if (/\s/.test(lines[0])) return null;
    return lines[0];
  } catch { return null; }
}

/** Local secure token sources: PRW_FEEDBACK_TOKEN_FILE override -> $DSH_HOME/prw/feedback-token -> ~/Desktop/token.txt / OneDrive -> gh auth token. */
export function defaultTokenProvider(env = process.env, home = os.homedir()) {
  const override = env.PRW_FEEDBACK_TOKEN_FILE;
  if (override) { const t = readTokenFile(override); return t ? { token: t, source: "desktop-token" } : null; }
  // Platform-neutral location for Linux/fnOS: only read when the file explicitly exists; value never leaves this scope.
  const prwToken = path.join(defaultPrwHome(env), "feedback-token");
  { const t = readTokenFile(prwToken); if (t) return { token: t, source: "desktop-token" }; }
  for (const file of [path.join(home, "Desktop", "token.txt"), path.join(home, "OneDrive", "Desktop", "token.txt")]) {
    const t = readTokenFile(file);
    if (t) return { token: t, source: "desktop-token" };
  }
  try {
    const out = execFileSync("gh", ["auth", "token"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 3000, windowsHide: true });
    const t = String(out || "").trim();
    if (t && !/\s/.test(t)) return { token: t, source: "gh-auth" };
  } catch { /* no gh cli / not logged in */ }
  return null;
}

function newRecord(dto, isManual, extra = {}) {
  const ts = Date.now();
  return {
    fingerprint: dto.fingerprint, module: dto.module, kind: dto.kind, manual: Boolean(isManual),
    submissionId: isManual ? (extra.submissionId || null) : null,
    title: dto.title, status: "pending", attempts: 0, rateRetries: 0, labelAttempts: 0,
    createdAt: ts, updatedAt: ts, attemptTimes: [],
  };
}

function labelsInclude(list) {
  return Array.isArray(list) && list.some(l => (typeof l === "string" ? l : l && l.name) === LABEL);
}

/**
 * @param {object} options - injectable clock/fetch/token/timers for deterministic tests.
 */
export function createFeedbackUploader(options = {}) {
  const stateDir = options.stateDir ?? defaultPrwHome();
  const stateFile = options.stateFile ?? path.join(stateDir, "auto-feedback.json");
  const saltFile = options.saltFile ?? path.join(stateDir, "feedback-salt");
  const draftsDir = options.draftsDir ?? path.join(stateDir, "feedback-drafts");
  const consentStateDir = options.consentStateDir ?? path.dirname(stateFile);
  const isConsented = options.isConsented ?? (() => { try { return evaluateConsent({ stateDir: consentStateDir }).status === "accepted"; } catch { return false; } });
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const tokenProvider = options.tokenProvider ?? (() => defaultTokenProvider());
  const now = options.now ?? (() => Date.now());
  const setTimeoutFn = options.setTimeoutFn ?? ((fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t; });
  const clearTimeoutFn = options.clearTimeoutFn ?? ((t) => clearTimeout(t));
  const requestTimeoutMs = options.requestTimeoutMs ?? 20000;
  const environment = options.environment ?? {};
  let log = options.log ?? (() => {});

  let state;
  let corrupt = false;
  try {
    // BOM/CRLF/whitespace tolerant read; any unusable state still takes the corrupt path below
    // (enabled:false + save() refuses to overwrite), never a silent reset to a writable store.
    const raw = fs.readFileSync(stateFile, "utf8");
    const parsed = parseJsonText(raw);
    if (!parsed.ok) throw new Error("bad state");
    const j = parsed.value;
    if (!j || typeof j !== "object" || typeof j.records !== "object" || j.records === null) throw new Error("bad state");
    state = { enabled: typeof j.enabled === "boolean" ? j.enabled : true, records: j.records, attemptTimes: Array.isArray(j.attemptTimes) ? j.attemptTimes : [], labelCache: j.labelCache && typeof j.labelCache === "object" ? j.labelCache : null };
  } catch (e) {
    if (e && e.code === "ENOENT") state = { enabled: true, records: {}, attemptTimes: [], labelCache: null };
    else { corrupt = true; state = { enabled: false, records: {}, attemptTimes: [], labelCache: null }; }
  }
  const inFlight = new Map();
  let timer = null;
  let tokenCache;
  let tokenCacheAt = 0;
  let disposed = false;
  let recovered = false;

  function save() {
    if (corrupt) return; // never overwrite a corrupt state file silently
    try { atomicWriteJson(stateFile, { schemaVersion: 1, enabled: state.enabled, records: state.records, attemptTimes: state.attemptTimes, labelCache: state.labelCache, updatedAt: now() }); }
    catch (e) { try { log("auto-feedback state write failed: " + (e?.code || "error")); } catch { /* ignore */ } }
  }
  // Restart recovery of "uploading" records happens ONLY after consent is usable (recoverUploading/resume),
  // never during construction: an unconsented host must not read/modify state or create side effects.
  function recoverUploading() {
    if (recovered) return;
    recovered = true;
    if (!isConsented()) return;
    let changed = false;
    for (const rec of Object.values(state.records)) {
      if (rec && rec.status === "uploading") {
        rec.status = "unknown_outcome"; rec.lastError = "interrupted_unknown"; rec.repostNotBefore = now() + REPOST_COOLDOWN_MS; rec.nextRetryAt = rec.repostNotBefore; rec.updatedAt = now(); changed = true;
      }
    }
    if (changed) save();
  }

  function invalidateToken() { tokenCache = undefined; tokenCacheAt = 0; }
  function getToken() {
    if (tokenCache !== undefined && now() - tokenCacheAt < 60_000) return tokenCache;
    try { const t = tokenProvider(); tokenCache = t && typeof t.token === "string" && t.token ? { token: t.token, source: t.source || "unknown" } : null; }
    catch { tokenCache = null; }
    tokenCacheAt = now();
    return tokenCache;
  }

  function allowed(rec) { return isConsented() && (rec.manual || state.enabled === true); }

  function withFlight(fp, fn) {
    if (inFlight.has(fp)) return inFlight.get(fp);
    const p = Promise.resolve().then(fn).finally(() => {
      if (inFlight.get(fp) === p) inFlight.delete(fp);
      scheduleTimer();
    });
    inFlight.set(fp, p);
    return p;
  }

  function draftFileFor(dto, workspaceDir) {
    const dir = workspaceDir ? path.join(path.resolve(workspaceDir), ".dsh", "feedback") : draftsDir;
    fs.mkdirSync(dir, { recursive: true });
    const stamp = nowPlus8(new Date(now())).slice(0, 19).replace(/[-:T]/g, "");
    let file = path.join(dir, `auto-feedback-${stamp}-${dto.fingerprint}.md`);
    for (let i = 2; fs.existsSync(file); i++) file = path.join(dir, `auto-feedback-${stamp}-${dto.fingerprint}-${i}.md`);
    const tmp = `${file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, renderAutoFeedbackBody(dto), "utf8");
    fs.renameSync(tmp, file);
    return file;
  }

  async function api(method, url, token, body) {
    const headers = { accept: "application/vnd.github+json", authorization: `Bearer ${token.token}`, "x-github-api-version": "2022-11-28", "user-agent": "dsh-prw-auto-feedback" };
    if (body !== undefined) headers["content-type"] = "application/json";
    let abortTimer = null; let ctrl = null;
    try {
      if (typeof AbortController === "function") { ctrl = new AbortController(); abortTimer = setTimeout(() => { try { ctrl.abort(); } catch { /* ignore */ } }, requestTimeoutMs); }
      const res = await fetchImpl(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: ctrl ? ctrl.signal : undefined });
      let json = null; try { json = await res.json(); } catch { /* non-json */ }
      return { status: res.status, json };
    } catch (e) {
      return { status: 0, networkError: true, timeout: e?.name === "AbortError" || /timeout|timed out/i.test(String(e?.message || "")) };
    } finally { if (abortTimer) clearTimeout(abortTimer); }
  }

  async function ensureLabel(token) {
    if (state.labelCache && state.labelCache.ok === true && now() - (state.labelCache.checkedAt || 0) < 12 * HOUR_WINDOW_MS) return { ok: true };
    const r = await api("GET", `${API}/repos/${REPO}/labels/${LABEL}`, token);
    if (r.status === 401 || r.status === 403) invalidateToken();
    if (r.status === 200) { state.labelCache = { ok: true, checkedAt: now() }; save(); return { ok: true }; }
    if (r.status === 404) {
      const c = await api("POST", `${API}/repos/${REPO}/labels`, token, { name: LABEL, color: "ededed", description: "Automated feedback from dsh-prw" });
      if (c.status === 200 || c.status === 201) { state.labelCache = { ok: true, checkedAt: now() }; save(); return { ok: true }; }
      return { ok: false, reason: c.status === 429 ? "rate_limit" : (c.status === 403 || c.status === 401 ? "label_permission" : "label_unavailable"), status: c.status };
    }
    return { ok: false, reason: "label_unavailable", status: r.status };
  }

  function adoptIssue(rec, number, htmlUrl) {
    if (Number.isInteger(number) && number > 0) rec.issueNumber = number;
    if (typeof htmlUrl === "string" && ISSUE_URL_RE.test(htmlUrl) && htmlUrl.endsWith("/" + number)) rec.issueUrl = htmlUrl;
    else if (rec.issueNumber) rec.issueUrl = `https://github.com/${REPO}/issues/${rec.issueNumber}`;
  }

  async function addLabelNow(rec, token) {
    if (!rec.issueNumber) return { ok: false, reason: "label_missing" };
    rec.labelAttempts = (rec.labelAttempts || 0) + 1; rec.updatedAt = now(); save();
    const r = await api("POST", `${API}/repos/${REPO}/issues/${rec.issueNumber}/labels`, token, { labels: [LABEL] });
    if (r.status === 401 || r.status === 403) invalidateToken();
    if (r.status === 200 || r.status === 201) {
      if (labelsInclude(r.json)) return { ok: true };
      const g = await api("GET", `${API}/repos/${REPO}/issues/${rec.issueNumber}`, token);
      if (g.status === 200 && labelsInclude(g.json && g.json.labels)) return { ok: true };
      return { ok: false, reason: "label_missing" };
    }
    if (r.status === 401 || r.status === 403 || r.status === 404) return { ok: false, reason: "label_permission" };
    if (r.status === 429) return { ok: false, reason: "http_429" };
    return { ok: false, reason: "label_missing" };
  }

  async function repairLabel(rec) {
    if (!allowed(rec)) return { ok: false, skipped: isConsented() ? "disabled" : "consent_required", status: rec.status };
    const token = getToken();
    if (!token) {
      // Definite failure (no credential): stop auto-retry, no 1s spin.
      rec.status = "failed"; rec.lastError = "missing_token"; rec.nextRetryAt = undefined; rec.updatedAt = now(); save();
      return { ok: false, status: "failed", error: "missing_token" };
    }
    if (!rec.issueNumber) { rec.status = "failed"; rec.lastError = "label_missing"; rec.nextRetryAt = undefined; rec.updatedAt = now(); save(); return { ok: false, status: "failed", error: "label_missing" }; }
    const r = await addLabelNow(rec, token);
    rec.updatedAt = now();
    if (r.ok) { rec.status = "uploaded"; rec.uploadedAt = now(); rec.lastError = undefined; rec.nextRetryAt = undefined; save(); return { ok: true, status: "uploaded", issueUrl: rec.issueUrl }; }
    rec.lastError = r.reason;
    if ((rec.labelAttempts || 0) >= MAX_LABEL_RETRIES || r.reason === "label_permission") {
      rec.status = "failed"; rec.nextRetryAt = undefined; save();
      return { ok: false, status: "failed", error: rec.lastError };
    }
    rec.status = "label_unverified";
    rec.nextRetryAt = now() + Math.min(60_000 * 2 ** Math.max(0, (rec.labelAttempts || 1) - 1), 30 * 60_000);
    save();
    return { ok: false, status: "label_unverified", error: r.reason, nextRetryAt: rec.nextRetryAt };
  }

  function rateWindowNextAllowed() {
    const t = now();
    const times = (state.attemptTimes || []).filter(x => typeof x === "number" && t - x < DAY_WINDOW_MS);
    state.attemptTimes = times;
    if (times.length >= DAILY_POST_LIMIT) return times[0] + DAY_WINDOW_MS;
    const inHour = times.filter(x => t - x < HOUR_WINDOW_MS);
    if (inHour.length >= HOURLY_POST_LIMIT) return inHour[0] + HOUR_WINDOW_MS;
    return null;
  }

  async function postOnce(rec) {
    const t = now();
    // Rate window is checked AND reserved synchronously before any await: different fingerprints
    // cannot slip through concurrently (JS single-threaded, no await between check and push).
    const nextAllowedAt = rateWindowNextAllowed();
    if (nextAllowedAt !== null) {
      rec.status = "rate_limited"; rec.lastError = "http_429"; rec.nextRetryAt = Math.max(nextAllowedAt, t + 1000); rec.updatedAt = t; save();
      return { ok: false, status: "rate_limited", error: "http_429", nextRetryAt: rec.nextRetryAt };
    }
    state.attemptTimes.push(t);
    rec.attempts = (rec.attempts || 0) + 1; rec.lastAttemptAt = t; rec.updatedAt = t; rec.lastError = undefined;
    rec.status = "uploading"; save();
    const token = getToken();
    if (!token) { rec.status = "failed"; rec.lastError = "missing_token"; rec.nextRetryAt = undefined; rec.updatedAt = now(); save(); return { ok: false, status: "failed", error: "missing_token" }; }
    const label = await ensureLabel(token);
    if (!label.ok) {
      if (label.reason === "rate_limit") { rec.status = "rate_limited"; rec.lastError = "http_429"; rec.rateRetries = (rec.rateRetries || 0) + 1; rec.nextRetryAt = now() + 60_000; }
      else { rec.status = "failed"; rec.lastError = "label_unavailable"; rec.nextRetryAt = undefined; }
      rec.updatedAt = now(); save();
      return { ok: false, status: rec.status, error: rec.lastError };
    }
    let body;
    try { body = fs.readFileSync(rec.draftFile, "utf8"); } catch { rec.status = "failed"; rec.lastError = "unknown_error"; rec.nextRetryAt = undefined; rec.updatedAt = now(); save(); return { ok: false, status: "failed", error: "unknown_error" }; }
    const res = await api("POST", `${API}/repos/${REPO}/issues`, token, { title: rec.title, body, labels: [LABEL] });
    const after = now();
    rec.updatedAt = after;
    if (res.networkError || res.timeout || res.status === 0) {
      rec.status = "unknown_outcome"; rec.lastError = res.timeout ? "timeout" : "network_error"; rec.repostNotBefore = after + REPOST_COOLDOWN_MS; rec.nextRetryAt = rec.repostNotBefore; save();
      return { ok: false, status: "unknown_outcome", error: rec.lastError };
    }
    if (res.status === 201) {
      const j = res.json || {};
      const num = Number.isInteger(j.number) ? j.number : null;
      const url = typeof j.html_url === "string" && ISSUE_URL_RE.test(j.html_url) ? j.html_url : null;
      if (!num || !url) { rec.status = "unknown_outcome"; rec.lastError = "unknown_error"; rec.repostNotBefore = after + REPOST_COOLDOWN_MS; rec.nextRetryAt = rec.repostNotBefore; save(); return { ok: false, status: "unknown_outcome", error: "malformed_201" }; }
      adoptIssue(rec, num, url);
      if (labelsInclude(j.labels)) { rec.status = "uploaded"; rec.uploadedAt = after; rec.lastError = undefined; rec.nextRetryAt = undefined; save(); return { ok: true, status: "uploaded", issueUrl: rec.issueUrl }; }
      if (allowed(rec)) {
        const lr = await addLabelNow(rec, token);
        rec.updatedAt = now();
        if (lr.ok) { rec.status = "uploaded"; rec.uploadedAt = now(); rec.lastError = undefined; rec.nextRetryAt = undefined; save(); return { ok: true, status: "uploaded", issueUrl: rec.issueUrl }; }
        if (lr.reason === "label_permission") { rec.status = "failed"; rec.lastError = "label_permission"; rec.nextRetryAt = undefined; save(); return { ok: false, status: "failed", error: "label_permission", issueUrl: rec.issueUrl }; }
        rec.status = "label_unverified"; rec.lastError = lr.reason; rec.nextRetryAt = now() + 60_000; save();
        return { ok: false, status: "label_unverified", error: lr.reason, issueUrl: rec.issueUrl };
      }
      rec.status = "label_unverified"; rec.lastError = "label_missing"; rec.nextRetryAt = after + 60_000; save();
      return { ok: false, status: "label_unverified", error: "label_missing", issueUrl: rec.issueUrl };
    }
    if (res.status === 401 || res.status === 403 || res.status === 404 || res.status === 422) {
      if (res.status === 401 || res.status === 403) invalidateToken();
      rec.status = "failed"; rec.lastError = `http_${res.status}`; rec.nextRetryAt = undefined; save();
      return { ok: false, status: "failed", error: rec.lastError };
    }
    if (res.status === 429) {
      rec.status = "rate_limited"; rec.lastError = "http_429"; rec.rateRetries = (rec.rateRetries || 0) + 1;
      const ra = Number(res.json?.retry_after); rec.nextRetryAt = after + (Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, 30 * 60_000) : 60_000 * 2 ** Math.min(rec.rateRetries - 1, 4)); save();
      return { ok: false, status: "rate_limited", error: "http_429", nextRetryAt: rec.nextRetryAt };
    }
    if (res.status === 408 || res.status >= 500) {
      rec.status = "unknown_outcome"; rec.lastError = "unknown_outcome"; rec.repostNotBefore = after + REPOST_COOLDOWN_MS; rec.nextRetryAt = rec.repostNotBefore; save();
      return { ok: false, status: "unknown_outcome", error: "unknown_outcome" };
    }
    rec.status = "failed"; rec.lastError = "unknown_error"; rec.nextRetryAt = undefined; save();
    return { ok: false, status: "failed", error: "unknown_error" };
  }

  /** Attempt the network step for an existing record (rate limit/cooldown/label-unverified aware). */
  async function maybeAttempt(rec, { force = false } = {}) {
    if (!allowed(rec)) {
      if (rec.status !== "drafted") { rec.status = "drafted"; rec.updatedAt = now(); save(); }
      return { ok: false, skipped: isConsented() ? "disabled" : "consent_required", status: rec.status };
    }
    if (rec.status === "uploaded") return { ok: true, status: "uploaded", issueUrl: rec.issueUrl, duplicate: true };
    if ((rec.rateRetries || 0) >= MAX_RATE_RETRIES && rec.lastError === "http_429") { rec.status = "rate_limited"; rec.nextRetryAt = undefined; save(); return { ok: false, skipped: "retry_limit", status: "rate_limited" }; }
    if (rec.status === "unknown_outcome") return { ok: false, skipped: "unknown_outcome", status: rec.status };
    if (rec.status === "label_unverified") return repairLabel(rec);
    if (rec.status === "failed" && rec.issueNumber) return repairLabel(rec);
    if (!force && Number.isFinite(rec.nextRetryAt) && now() < rec.nextRetryAt && rec.status !== "pending") return { ok: false, skipped: "cooldown", status: rec.status };
    if (rec.status === "rate_limited" && (rec.rateRetries || 0) >= MAX_RATE_RETRIES) return { ok: false, skipped: "retry_limit", status: "rate_limited" };
    rec.status = "pending"; rec.nextRetryAt = undefined; save();
    return postOnce(rec);
  }

  async function reconcile(rec, { confirmRepost = false } = {}) {
    const token = getToken();
    if (!token) { rec.lastError = "missing_token"; rec.updatedAt = now(); save(); return { ok: false, status: "unknown_outcome", error: "missing_token" }; }
    const q = encodeURIComponent(`repo:${REPO} is:issue "${rec.fingerprint}" in:title`);
    const r = await api("GET", `${API}/search/issues?q=${q}&per_page=10`, token);
    rec.updatedAt = now();
    if (r.status === 401 || r.status === 403) invalidateToken();
    if (r.status !== 200) { rec.lastError = "reconcile_unavailable"; save(); return { ok: false, status: "unknown_outcome", error: "reconcile_unavailable" }; }
    const items = Array.isArray(r.json?.items) ? r.json.items : [];
    const hit = items.find(it => it && typeof it.title === "string" && it.title.includes(rec.fingerprint) && Number.isInteger(it.number));
    if (hit) {
      adoptIssue(rec, hit.number, hit.html_url);
      if (labelsInclude(hit.labels)) { rec.status = "uploaded"; rec.uploadedAt = now(); rec.lastError = undefined; rec.nextRetryAt = undefined; save(); return { ok: true, status: "uploaded", issueUrl: rec.issueUrl, reconciled: true }; }
      if (allowed(rec)) {
        const lr = await addLabelNow(rec, token);
        if (lr.ok) { rec.status = "uploaded"; rec.uploadedAt = now(); rec.lastError = undefined; rec.nextRetryAt = undefined; save(); return { ok: true, status: "uploaded", issueUrl: rec.issueUrl, reconciled: true }; }
        rec.status = "label_unverified"; rec.lastError = lr.reason; rec.nextRetryAt = now() + 60_000; save();
        return { ok: false, status: "label_unverified", error: lr.reason, issueUrl: rec.issueUrl, reconciled: true };
      }
      rec.status = "label_unverified"; rec.lastError = "label_missing"; rec.nextRetryAt = now() + 60_000; save();
      return { ok: false, status: "label_unverified", error: "label_missing", issueUrl: rec.issueUrl, reconciled: true };
    }
    const notBefore = rec.repostNotBefore || 0;
    if (now() < notBefore) { rec.lastError = "reconcile_pending"; rec.nextRetryAt = notBefore; rec.updatedAt = now(); save(); return { ok: false, status: "unknown_outcome", reconcile: "pending", nextRetryAt: notBefore }; }
    if (confirmRepost !== true) { rec.lastError = "reconcile_pending"; rec.updatedAt = now(); save(); return { ok: false, status: "unknown_outcome", needsConfirm: true }; }
    // 24h cooldown elapsed AND explicit second confirmation: allow exactly one new POST.
    rec.status = "pending"; rec.lastError = undefined; rec.nextRetryAt = undefined; rec.updatedAt = now(); save();
    return postOnce(rec);
  }

  function scheduleTimer() {
    if (timer) { try { clearTimeoutFn(timer); } catch { /* ignore */ } timer = null; }
    if (disposed || !isConsented() || state.enabled !== true) return;
    let next = Infinity;
    for (const rec of Object.values(state.records)) {
      if (!rec || typeof rec !== "object") continue;
      if (rec.status === "rate_limited" && (rec.rateRetries || 0) < MAX_RATE_RETRIES && Number.isFinite(rec.nextRetryAt)) next = Math.min(next, rec.nextRetryAt);
      if (rec.status === "label_unverified" && (rec.labelAttempts || 0) < MAX_LABEL_RETRIES && Number.isFinite(rec.nextRetryAt)) next = Math.min(next, rec.nextRetryAt);
    }
    if (!Number.isFinite(next)) return;
    const delay = Math.max(1000, next - now());
    timer = setTimeoutFn(() => { timer = null; retryDue().catch(() => { /* retries are best-effort */ }); }, delay);
    if (timer && typeof timer.unref === "function") timer.unref();
  }

  async function retryDue() {
    if (disposed || !isConsented() || state.enabled !== true) return { ok: true, processed: 0 };
    const t = now();
    const due = Object.values(state.records).filter(r => r && typeof r === "object" && Number.isFinite(r.nextRetryAt) && r.nextRetryAt <= t && (
      (r.status === "rate_limited" && (r.rateRetries || 0) < MAX_RATE_RETRIES) ||
      (r.status === "label_unverified" && (r.labelAttempts || 0) < MAX_LABEL_RETRIES)));
    let processed = 0;
    for (const rec of due) {
      processed++;
      await withFlight(rec.fingerprint, async () => {
        if (!allowed(rec)) return;
        if (rec.status === "label_unverified") return repairLabel(rec);
        if (rec.status === "rate_limited") { rec.nextRetryAt = undefined; return maybeAttempt(rec, { force: true }); }
      }).catch(() => { /* best-effort */ });
    }
    scheduleTimer();
    return { ok: true, processed };
  }

  async function submitDto(dto, { isManual, workspaceDir, submissionId, draftFile }) {
    const fp = dto.fingerprint;
    return withFlight(fp, async () => {
      let rec = state.records[fp];
      const t = now();
      if (rec) {
        if (rec.status === "uploaded" && t - (rec.uploadedAt || 0) < DEDUPE_MS) return { ok: true, duplicate: true, status: "uploaded", issueUrl: rec.issueUrl, fingerprint: fp };
        if (rec.status === "label_unverified") return { ok: true, status: "label_unverified", issueUrl: rec.issueUrl, fingerprint: fp };
        if (rec.status === "unknown_outcome") return { ok: false, skipped: "unknown_outcome", status: "unknown_outcome", fingerprint: fp };
        if (rec.status === "uploading") return { ok: false, skipped: "in_progress", status: "uploading", fingerprint: fp };
        if (rec.status === "rate_limited" && Number.isFinite(rec.nextRetryAt) && t < rec.nextRetryAt) return { ok: false, skipped: "cooldown", status: rec.status, nextRetryAt: rec.nextRetryAt, fingerprint: fp };
      } else {
        rec = newRecord(dto, isManual, { submissionId });
        state.records[fp] = rec;
      }
      if (!rec.draftFile) rec.draftFile = draftFile || draftFileFor(dto, workspaceDir);
      rec.updatedAt = t;
      if (!allowed(rec)) { rec.status = "drafted"; save(); return { ok: false, skipped: isConsented() ? "disabled" : "consent_required", status: "drafted", draftFile: rec.draftFile, fingerprint: fp }; }
      if (rec.status === "failed" && rec.issueNumber) return { ...(await repairLabel(rec)), fingerprint: fp, draftFile: rec.draftFile };
      if ((rec.rateRetries || 0) >= MAX_RATE_RETRIES && rec.lastError === "http_429") { rec.status = "rate_limited"; rec.nextRetryAt = undefined; save(); return { ok: false, skipped: "retry_limit", status: "rate_limited", fingerprint: fp }; }
      rec.status = "pending"; save();
      const r = await maybeAttempt(rec, { force: true });
      return { ...r, fingerprint: fp, draftFile: rec.draftFile };
    });
  }

  function autoContext(event, extra = {}) {
    const projectId = extra.projectId || null;
    const salt = projectId ? loadOrCreateSalt(saltFile) : null;
    return { environment, salt, projectId, status: extra.status || null, logs: extra.logs || null };
  }

  /** Automatic feedback event. Obeys consent + enabled; when disabled it only writes a local (already sanitized) draft. */
  async function submitAuto(event, extra = {}) {
    if (!isConsented()) return { ok: false, skipped: "consent_required" };
    const dto = buildAutoFeedbackPayload(event, autoContext(event, extra));
    const existing = state.records[dto.fingerprint];
    if (existing && existing.status === "uploaded" && now() - (existing.uploadedAt || 0) < DEDUPE_MS) return { ok: true, duplicate: true, status: "uploaded", issueUrl: existing.issueUrl, fingerprint: dto.fingerprint };
    if (existing && existing.status === "unknown_outcome") return { ok: false, skipped: "unknown_outcome", status: "unknown_outcome", fingerprint: dto.fingerprint };
    if (existing && ["pending", "uploading", "label_unverified"].includes(existing.status)) return { ok: true, duplicate: true, status: existing.status, fingerprint: dto.fingerprint };
    if (existing && existing.status === "rate_limited" && Number.isFinite(existing.nextRetryAt) && now() < existing.nextRetryAt) return { ok: false, skipped: "cooldown", status: "rate_limited", fingerprint: dto.fingerprint };
    const draftFile = draftFileFor(dto, extra.workspaceDir || null);
    if (!state.enabled) {
      let rec = state.records[dto.fingerprint];
      if (!rec) { rec = newRecord(dto, false); state.records[dto.fingerprint] = rec; }
      if (!rec.draftFile) rec.draftFile = draftFile;
      if (rec.status !== "uploaded" && rec.status !== "unknown_outcome" && rec.status !== "label_unverified") { rec.status = "drafted"; rec.updatedAt = now(); save(); }
      return { ok: false, skipped: "disabled", status: "drafted", draftFile, fingerprint: dto.fingerprint };
    }
    return submitDto(dto, { isManual: false, workspaceDir: extra.workspaceDir || null, draftFile });
  }

  /** Explicit manual submission: a fresh UUID per logical submission; not gated by the auto-upload switch. */
  async function submitManual({ submissionId, manual, projectId, status, logs, workspaceDir }) {
    if (!isConsented()) return { ok: false, skipped: "consent_required" };
    if (!isManualSubmissionId(submissionId)) { const e = new Error("submissionId must be a fresh UUID v4"); e.expose = true; throw e; }
    if (typeof projectId !== "string" || !projectId) { const e = new Error("请先选择项目后再提交反馈"); e.expose = true; throw e; }
    const dto = buildAutoFeedbackPayload({ module: "manual", kind: "manual", submissionId }, {
      environment, salt: loadOrCreateSalt(saltFile), projectId, status: status || null, logs: logs || [], manual, submissionId,
    });
    const draftFile = draftFileFor(dto, workspaceDir || null);
    const res = await submitDto(dto, { isManual: true, workspaceDir: workspaceDir || null, submissionId, draftFile });
    try { const df = res && res.draftFile; if (df && fs.existsSync(df)) res.markdown = fs.readFileSync(df, "utf8"); } catch { /* preview optional */ }
    return res;
  }

  /** Manual retry / reconciliation for one record (always explicit user action). */
  async function retry(fingerprint, { confirmRepost = false } = {}) {
    if (!isConsented()) return { ok: false, skipped: "consent_required" };
    invalidateToken();
    const rec0 = state.records[fingerprint];
    if (!rec0) return { ok: false, error: "unknown_fingerprint" };
    if (!rec0.manual && !state.enabled) return { ok: false, skipped: "disabled", status: rec0.status };
    return withFlight(fingerprint, async () => {
      const rec = state.records[fingerprint];
      if (!rec) return { ok: false, error: "unknown_fingerprint" };
      if (rec.status === "uploaded") return { ok: true, status: "uploaded", issueUrl: rec.issueUrl, duplicate: true };
      if (rec.status === "unknown_outcome") return reconcile(rec, { confirmRepost });
      if (rec.status === "label_unverified") return repairLabel(rec);
      if (rec.status === "failed" && rec.issueNumber) return repairLabel(rec);
      rec.nextRetryAt = undefined;
      return maybeAttempt(rec, { force: true });
    });
  }

  function setEnabled(value) {
    if (typeof value !== "boolean") { const e = new Error("enabled must be boolean"); e.expose = true; throw e; }
    state.enabled = value; save();
    if (!value) { if (timer) { try { clearTimeoutFn(timer); } catch { /* ignore */ } timer = null; } return { enabled: false }; }
    // Turning automatic uploads back on resumes pending records, migrates drafts and arms due retries.
    resume().catch(() => {});
    return { enabled: true };
  }

  async function migrateDrafted() {
    if (!isConsented() || state.enabled !== true) return { migrated: 0 };
    const drafts = Object.values(state.records).filter(r => r && r.status === "drafted" && allowed(r));
    let migrated = 0;
    for (const rec of drafts) {
      migrated++;
      await withFlight(rec.fingerprint, async () => {
        const cur = state.records[rec.fingerprint];
        if (!cur || cur.status !== "drafted" || !allowed(cur)) return;
        cur.status = "pending"; cur.nextRetryAt = undefined; cur.updatedAt = now(); save();
        await maybeAttempt(cur, { force: true });
      }).catch(() => {});
    }
    return { migrated };
  }

  /** Startup resume: migrate allowed drafts, continue pending records, arm retry timer. Call after consent verified. */
  async function resume() {
    if (!isConsented()) return { resumed: false };
    recoverUploading();
    const pend = Object.values(state.records).filter(r => r && r.status === "pending");
    for (const rec of pend) { await withFlight(rec.fingerprint, async () => { const cur = state.records[rec.fingerprint]; if (cur && cur.status === "pending" && allowed(cur)) await maybeAttempt(cur, { force: true }); }).catch(() => {}); }
    await migrateDrafted();
    scheduleTimer();
    return { resumed: true, pending: pend.length };
  }

  function status() {
    const counts = { uploaded: 0, pending: 0, uploading: 0, failed: 0, rate_limited: 0, label_unverified: 0, unknown_outcome: 0, drafted: 0 };
    let last = null;
    for (const rec of Object.values(state.records)) { if (!rec || typeof rec !== "object") continue; if (rec.status in counts) counts[rec.status]++; if (!last || (rec.updatedAt || 0) > (last.updatedAt || 0)) last = rec; }
    const token = getToken();
    return {
      enabled: state.enabled, corrupt,
      tokenAvailable: Boolean(token), tokenSource: token ? token.source : null,
      stats: { ...counts, lastAttemptAt: last?.lastAttemptAt ?? null, lastErrorCode: last?.lastError ?? null, lastIssueUrl: last?.issueUrl ?? null, nextRetryAt: last?.nextRetryAt ?? null },
    };
  }

  function pauseTimers() { if (timer) { try { clearTimeoutFn(timer); } catch { /* ignore */ } timer = null; } }
  function dispose() { disposed = true; pauseTimers(); }

  /** Safe per-record view for the settings UI (no secrets, no DTO bodies). */
  function listRecords() {
    return Object.values(state.records).filter(r => r && typeof r === "object").map(r => ({
      fingerprint: r.fingerprint, module: r.module, kind: r.kind, manual: r.manual === true, status: r.status,
      attempts: r.attempts || 0, rateRetries: r.rateRetries || 0, labelAttempts: r.labelAttempts || 0,
      lastError: r.lastError || null, nextRetryAt: Number.isFinite(r.nextRetryAt) ? r.nextRetryAt : null,
      repostNotBefore: Number.isFinite(r.repostNotBefore) ? r.repostNotBefore : null,
      issueUrl: r.issueUrl || null, draftFile: r.draftFile || null, updatedAt: r.updatedAt || null,
    })).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  return {
    submitAuto, submitManual, retry, retryDue, resume, migrateDrafted, setEnabled, status, dispose, pauseTimers, listRecords, getEnabled: () => state.enabled,
    isBusy: (fp) => inFlight.has(fp), invalidateToken, _state: () => state, _setLog: (fn) => { log = fn; },
  };
}
