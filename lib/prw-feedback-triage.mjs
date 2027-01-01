// Read-only unified triage for automatic feedback (GitHub issues + local auto-feedback state).
// stdlib only. Never writes GitHub, never retries uploads, never writes the local state, never reads
// draft files or other local files, never emits issue-body free text and never prints tokens.
// All network/file/clock access is injectable (fetchImpl / tokenProvider / now / readState / fetch)
// so the tests run fully offline.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  GITHUB_REPO, GITHUB_API, AUTO_FEEDBACK_LABEL, MODULES, KINDS, MODULE_LABELS, KIND_LABELS,
  ERROR_CLASSES, scrubToken,
} from "./prw-auto-feedback.mjs";
import { defaultTokenProvider } from "./prw-feedback-upload.mjs";
import { defaultPrwHome } from "./prw-consent.mjs";
import { nowPlus8, redactSecrets } from "./prw-progress.mjs";

// Re-export the shared feedback constants (read-only imports from the existing modules).
export { GITHUB_REPO, GITHUB_API, AUTO_FEEDBACK_LABEL, MODULES, KINDS, MODULE_LABELS, KIND_LABELS, ERROR_CLASSES };

export const TRIAGE_SCHEMA_VERSION = 1;
export const DEPRECATED_REPOS = Object.freeze(["scrwzk2bzc-a11y/prw"]);
// Frozen §2.3.1: stale_old_version is only a candidate for these legacy versions (with no new report in the window).
export const LEGACY_STALE_VERSIONS = Object.freeze(["0.3.0", "0.4.0-preview.1"]);
export const DEFAULT_SINCE_DAYS = 7;
export const MAX_PAGES = 5;
export const PER_PAGE = 100;
export const REQUEST_TIMEOUT_MS = 20000;

const DAY_MS = 24 * 60 * 60 * 1000;
const FP_RE = /^[0-9a-f]{16}$/;
const VERSION_RE = /^[0-9A-Za-z.+-]{1,32}$/;
const SHORT_RE = /^[0-9A-Za-z.+_-]{1,24}$/;
const SAFE_PATH_PART_RE = /^[A-Za-z0-9_.-]+$/;
const RETRY_STATUSES = Object.freeze(["failed", "rate_limited", "label_unverified"]);
const PENDING_STATUSES = Object.freeze(["pending", "uploading", "drafted", "unknown_outcome"]);
const PLATFORMS = Object.freeze(["win32", "darwin", "linux"]);
const ARCHES = Object.freeze(["x64", "arm64", "ia32"]);
const PROFILE_KINDS = Object.freeze(["desktop", "clientserver", "unknown"]);
const TOKEN_SOURCES = Object.freeze(["desktop-token", "gh-auth", "env-token", "unknown"]);

const HERE = path.dirname(fileURLToPath(import.meta.url));

function readCurrentVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(HERE, "..", "package.json"), "utf8"));
    return typeof pkg.version === "string" && VERSION_RE.test(pkg.version) ? pkg.version : "unknown";
  } catch { return "unknown"; }
}
export const CURRENT_PLUGIN_VERSION = readCurrentVersion();

/** Scrub a token (exact value if known) plus common credential shapes and URL userinfo. */
export function scrubTriageText(value, token) {
  let s = scrubToken(String(value ?? ""), token || "");
  s = s.replace(/\b(?:gh[pousr]_[A-Za-z0-9_]{8,}|github_pat_[A-Za-z0-9_]{8,}|sk-[A-Za-z0-9_-]{10,})\b/g, "[REDACTED]");
  s = s.replace(/(https?:\/\/)[^/\s:@]+:[^/\s@]+@/g, "$1[REDACTED]@");
  if (token) s = s.split(String(token)).join("[REDACTED]");
  return s;
}

function scrubDeep(value, token) {
  if (typeof value === "string") return scrubTriageText(value, token);
  if (Array.isArray(value)) return value.map((v) => scrubDeep(v, token));
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = scrubDeep(v, token);
    return out;
  }
  return value;
}

function isPlainObject(v) { return Boolean(v) && typeof v === "object" && !Array.isArray(v); }
function toCount(n) { return Number.isFinite(n) && n >= 0 ? Math.min(Math.floor(n), 1_000_000_000) : 0; }
function safeVersion(v) { return typeof v === "string" && VERSION_RE.test(v) ? v : null; }
function safeShort(v) { return typeof v === "string" && SHORT_RE.test(v) ? v : null; }

/** Normalize a fingerprint (16 lowercase hex) or return null. */
export function normalizeFingerprint(v) {
  if (typeof v !== "string") return null;
  const s = v.trim().toLowerCase();
  return FP_RE.test(s) ? s : null;
}

/** Fingerprint from the issue title (trailing 16 hex) or the body `指纹：` field. */
export function extractFingerprint(title, body) {
  if (typeof title === "string") {
    const m = /(?:^|[^0-9a-f])([0-9a-f]{16})\s*$/i.exec(title.trim());
    if (m) return m[1].toLowerCase();
  }
  if (typeof body === "string") {
    const m = /指纹[：:]\s*`?([0-9a-f]{16})`?/i.exec(body);
    if (m) return m[1].toLowerCase();
  }
  return null;
}

const LABEL_TO_MODULE = new Map(Object.entries(MODULE_LABELS).map(([id, label]) => [label, id]));
const LABEL_TO_KIND = new Map(Object.entries(KIND_LABELS).map(([id, label]) => [label, id]));

/** module/kind ids from the auto-feedback title tags (`[自动反馈][模块][类型]`) or body labels. */
export function parseTitleTags(title, body) {
  const out = { module: "unknown", kind: "unknown" };
  if (typeof title === "string") {
    const m = /^\[自动反馈\]\[([^\[\]]{1,24})\]\[([^\[\]]{1,24})\]/.exec(title);
    if (m) {
      if (LABEL_TO_MODULE.has(m[1])) out.module = LABEL_TO_MODULE.get(m[1]);
      if (LABEL_TO_KIND.has(m[2])) out.kind = LABEL_TO_KIND.get(m[2]);
      return out;
    }
  }
  if (typeof body === "string") {
    const m = /类型[：:]\s*([a-z][a-z-]{1,24})\s*\/\s*模块[：:]\s*([a-z][a-z-]{1,24})/.exec(body);
    if (m) {
      if (KINDS.includes(m[1])) out.kind = m[1];
      if (MODULES.includes(m[2])) out.module = m[2];
    }
  }
  return out;
}

function extractJsonBlocks(body) {
  const blocks = [];
  if (typeof body !== "string") return blocks;
  const re = /(`{3,4})json[ \t]*\r?\n([\s\S]*?)\r?\n\1/g;
  let m = null; let n = 0;
  while ((m = re.exec(body)) !== null && n < 20) {
    n++;
    if (m[2].length > 100000) continue;
    try { const v = JSON.parse(m[2]); if (isPlainObject(v)) blocks.push(v); } catch { /* optional: ignore unparsable blocks */ }
  }
  return blocks;
}

function pickEnum(v, allowed) { return typeof v === "string" && allowed.includes(v) ? v : null; }

/** Extract whitelisted metadata from the optional JSON blocks in the issue body. Never keeps free text. */
export function parseIssueBodyMetadata(body, { blocks } = {}) {
  const meta = {
    pluginVersion: null, errorClass: null, httpStatus: null, toolError: null,
    environment: { node: null, electron: null, platform: null, arch: null, dshVersion: null, profileKind: null },
  };
  const all = Array.isArray(blocks) ? blocks : extractJsonBlocks(body);
  for (const b of all) {
    if (!isPlainObject(b)) continue;
    if (meta.pluginVersion === null) meta.pluginVersion = safeVersion(b.pluginVersion);
    if (meta.errorClass === null) meta.errorClass = pickEnum(b.errorClass, ERROR_CLASSES);
    if (meta.httpStatus === null && Number.isInteger(b.httpStatus) && b.httpStatus >= 100 && b.httpStatus <= 599) meta.httpStatus = b.httpStatus;
    if (meta.toolError === null && typeof b.toolError === "boolean") meta.toolError = b.toolError;
    const e = meta.environment;
    if (e.node === null) e.node = safeShort(b.node);
    if (e.electron === null) e.electron = safeShort(b.electron);
    if (e.dshVersion === null) e.dshVersion = safeShort(b.dshVersion);
    if (e.platform === null) e.platform = pickEnum(b.platform, PLATFORMS);
    if (e.arch === null) e.arch = pickEnum(b.arch, ARCHES);
    if (e.profileKind === null) e.profileKind = pickEnum(b.profileKind, PROFILE_KINDS);
  }
  if (typeof body === "string") {
    const raw = body;
    if (meta.pluginVersion === null) { const m = /"pluginVersion"\s*:\s*"([0-9A-Za-z.+-]{1,32})"/.exec(raw); if (m) meta.pluginVersion = m[1]; }
    if (meta.errorClass === null) { const m = /"errorClass"\s*:\s*"([a-z_]{1,24})"/.exec(raw); if (m && ERROR_CLASSES.includes(m[1])) meta.errorClass = m[1]; }
    if (meta.httpStatus === null) { const m = /"httpStatus"\s*:\s*(\d{3})/.exec(raw); if (m) { const n = Number(m[1]); if (n >= 100 && n <= 599) meta.httpStatus = n; } }
    if (meta.toolError === null) { const m = /"toolError"\s*:\s*(true|false)/.exec(raw); if (m) meta.toolError = m[1] === "true"; }
    const e = meta.environment;
    if (e.node === null) { const m = /"node"\s*:\s*"([0-9A-Za-z.+_-]{1,24})"/.exec(raw); if (m) e.node = m[1]; }
    if (e.electron === null) { const m = /"electron"\s*:\s*"([0-9A-Za-z.+_-]{1,24})"/.exec(raw); if (m) e.electron = m[1]; }
    if (e.dshVersion === null) { const m = /"dshVersion"\s*:\s*"([0-9A-Za-z.+_-]{1,24})"/.exec(raw); if (m) e.dshVersion = m[1]; }
    if (e.platform === null) { const m = /"platform"\s*:\s*"(win32|darwin|linux)"/.exec(raw); if (m) e.platform = m[1]; }
    if (e.arch === null) { const m = /"arch"\s*:\s*"(x64|arm64|ia32)"/.exec(raw); if (m) e.arch = m[1]; }
    if (e.profileKind === null) { const m = /"profileKind"\s*:\s*"(desktop|clientserver|unknown)"/.exec(raw); if (m) e.profileKind = m[1]; }
  }
  const env = meta.environment;
  const hasEnv = Object.values(env).some((v) => v !== null);
  return { pluginVersion: meta.pluginVersion, errorClass: meta.errorClass, httpStatus: meta.httpStatus, toolError: meta.toolError, environment: hasEnv ? env : null };
}

function normalizeIso(v) {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(v)) return null;
  const ms = Date.parse(v);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}
function toIso(v) {
  if (typeof v === "number") return Number.isFinite(v) && v > 0 && v < 8.64e15 ? new Date(v).toISOString() : null;
  return normalizeIso(v);
}

function safeIssueUrl(v, repo) {
  if (typeof v !== "string") return null;
  if (!SAFE_PATH_PART_RE.test(String(repo).split("/")[0] || "") || !SAFE_PATH_PART_RE.test(String(repo).split("/")[1] || "")) return null;
  const re = new RegExp(`^https://github\\.com/${String(repo).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/issues/\\d+$`);
  return re.test(v) ? v : null;
}
function safeLastError(v) {
  if (typeof v !== "string" || v === "") return null;
  if (/^[A-Za-z0-9_.:-]{1,64}$/.test(v)) return v;
  return scrubTriageText(v, "").replace(/\s+/g, " ").slice(0, 64) || null;
}

/** Parse one raw GitHub issue into whitelisted metadata only (no title/body text is kept). */
export function parseGithubIssue(issue, { repo = GITHUB_REPO, currentVersion = CURRENT_PLUGIN_VERSION, sinceMs = 0 } = {}) {
  if (!isPlainObject(issue)) return { skip: "bad_issue" };
  if (issue.pull_request) return { skip: "pull_request" };
  if (!Number.isInteger(issue.number) || issue.number <= 0) return { skip: "bad_issue" };
  const labels = Array.isArray(issue.labels)
    ? issue.labels.map((l) => (typeof l === "string" ? l : isPlainObject(l) && typeof l.name === "string" ? l.name : null)).filter((l) => typeof l === "string" && /^[A-Za-z0-9_.-]{1,40}$/.test(l))
    : [];
  if (Array.isArray(issue.labels) && !labels.includes(AUTO_FEEDBACK_LABEL)) return { skip: "missing_label" };
  const title = typeof issue.title === "string" ? issue.title : "";
  const body = typeof issue.body === "string" ? issue.body : "";
  const fingerprint = extractFingerprint(title, body);
  const tags = parseTitleTags(title, body);
  const meta = parseIssueBodyMetadata(body);
  const createdAt = normalizeIso(issue.created_at);
  const updatedAt = normalizeIso(issue.updated_at);
  const isNew = createdAt !== null && Date.parse(createdAt) >= sinceMs;
  const isUpdated = !isNew && updatedAt !== null && Date.parse(updatedAt) >= sinceMs;
  const oldVersion = typeof meta.pluginVersion === "string" && meta.pluginVersion !== currentVersion;
  return {
    issue: {
      number: issue.number,
      state: issue.state === "open" || issue.state === "closed" ? issue.state : "unknown",
      fingerprint,
      module: tags.module,
      kind: tags.kind,
      labels,
      comments: toCount(issue.comments),
      createdAt,
      updatedAt,
      isNew,
      isUpdated,
      oldVersion,
      pluginVersion: meta.pluginVersion,
      errorClass: meta.errorClass,
      httpStatus: meta.httpStatus,
      toolError: meta.toolError,
      environment: meta.environment,
      url: `https://github.com/${repo}/issues/${issue.number}`,
    },
  };
}

function getHeader(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === "function") { try { return headers.get(name); } catch { return null; } }
  if (typeof headers === "object") {
    const k = Object.keys(headers).find((x) => x.toLowerCase() === name.toLowerCase());
    return k ? headers[k] : null;
  }
  return null;
}
function parseNextLink(link) {
  if (typeof link !== "string") return null;
  for (const part of link.split(",")) {
    const m = /<([^>]+)>\s*;\s*rel="?next"?/i.exec(part);
    if (m) return m[1];
  }
  return null;
}
function githubUrl(repo) {
  return `${GITHUB_API}/repos/${repo}/issues?state=all&labels=${encodeURIComponent(AUTO_FEEDBACK_LABEL)}&per_page=${PER_PAGE}&sort=updated&direction=desc`;
}
function emptyGithub(repo, extra = {}) {
  return {
    ok: false, skipped: false, partial: false, error: null, errorCode: null, repo,
    tokenSource: null, issues: [], pages: 0, fetched: 0, open: 0, closed: 0,
    inWindowNew: 0, inWindowUpdated: 0, diagnostics: { pullRequest: 0, missingLabel: 0, badIssue: 0, pagesTruncated: false },
    ...extra,
  };
}
function summarizeGithub(issues) {
  let open = 0, closed = 0, inWindowNew = 0, inWindowUpdated = 0;
  for (const i of issues) {
    if (i.state === "open") open++; else if (i.state === "closed") closed++;
    if (i.isNew) inWindowNew++;
    if (i.isUpdated) inWindowUpdated++;
  }
  return { open, closed, inWindowNew, inWindowUpdated };
}

/** Read-only GitHub fetch: GET only, bounded pagination (max 5 pages), no retries, token stays in memory. */
export async function fetchGithubIssues(options = {}) {
  const repo = options.repo || GITHUB_REPO;
  const token = options.token && typeof options.token.token === "string" && options.token.token ? options.token : null;
  const tokenSource = token ? (TOKEN_SOURCES.includes(options.token.source) ? options.token.source : "unknown") : null;
  const currentVersion = options.currentVersion || CURRENT_PLUGIN_VERSION;
  const sinceMs = Number.isFinite(options.sinceMs) ? options.sinceMs : 0;
  const maxPages = Number.isInteger(options.maxPages) && options.maxPages > 0 ? Math.min(options.maxPages, 20) : MAX_PAGES;
  const perPage = Number.isInteger(options.perPage) && options.perPage > 0 ? Math.min(options.perPage, 100) : PER_PAGE;
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const timeoutMs = Number.isFinite(options.requestTimeoutMs) && options.requestTimeoutMs > 0 ? options.requestTimeoutMs : REQUEST_TIMEOUT_MS;
  const secret = token ? token.token : null;
  const base = emptyGithub(repo, { tokenSource });
  if (typeof repo !== "string" || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) return { ...base, error: "invalid_repo", errorCode: "invalid_repo" };
  if (!token) return { ...base, error: "缺少 GitHub token（PRW_FEEDBACK_TOKEN_FILE / 桌面 token / gh auth 均不可用）；本地段已生成。", errorCode: "missing_token" };
  if (typeof fetchImpl !== "function") return { ...base, error: "当前运行环境没有 fetch；本地段已生成。", errorCode: "no_fetch" };

  const firstUrl = `${GITHUB_API}/repos/${repo}/issues?state=all&labels=${encodeURIComponent(AUTO_FEEDBACK_LABEL)}&per_page=${perPage}&sort=updated&direction=desc`;
  const headers = { accept: "application/vnd.github+json", authorization: `Bearer ${token.token}`, "x-github-api-version": "2022-11-28", "user-agent": "dsh-prw-feedback-triage" };
  const issues = [];
  const diagnostics = { pullRequest: 0, missingLabel: 0, badIssue: 0, pagesTruncated: false };
  let url = firstUrl; let pages = 0; let fetched = 0; let error = null; let errorCode = null; let partial = false;

  while (url && pages < maxPages) {
    let res = null;
    let abortTimer = null; let ctrl = null;
    try {
      if (typeof AbortController === "function") {
        ctrl = new AbortController();
        abortTimer = setTimeout(() => { try { ctrl.abort(); } catch { /* ignore */ } }, timeoutMs);
        if (abortTimer && typeof abortTimer.unref === "function") abortTimer.unref();
      }
      res = await fetchImpl(url, { method: "GET", headers, signal: ctrl ? ctrl.signal : undefined });
    } catch (e) {
      const msg = String(e && e.message ? e.message : e || "");
      const isTimeout = (e && e.name === "AbortError") || /abort|timeout|timed out/i.test(msg);
      errorCode = isTimeout ? "timeout" : "network_error";
      error = scrubTriageText(isTimeout ? "GitHub 请求超时/被中止；本地段已生成。" : `GitHub 网络错误：${msg.slice(0, 160) || "network_error"}；本地段已生成。`, secret);
      partial = issues.length > 0 || pages > 0;
      break;
    } finally { if (abortTimer) clearTimeout(abortTimer); }

    const status = Number(res && res.status) || 0;
    if (status !== 200) {
      errorCode = status === 429 ? "http_429" : status === 401 ? "http_401" : status === 403 ? "http_403" : `http_${status || 0}`;
      error = scrubTriageText(status === 429 ? "GitHub API 限流（HTTP 429）；本地段已生成。" : `GitHub API 返回 HTTP ${status || "unknown"}；本地段已生成。`, secret);
      partial = issues.length > 0 || pages > 0;
      break;
    }
    let data;
    try { data = await res.json(); } catch { errorCode = "bad_response"; error = "GitHub 响应不是有效 JSON；本地段已生成。"; partial = issues.length > 0 || pages > 0; break; }
    if (!Array.isArray(data)) { errorCode = "bad_response"; error = "GitHub 响应不是 issue 数组；本地段已生成。"; partial = issues.length > 0 || pages > 0; break; }
    pages++; fetched += data.length;
    for (const raw of data) {
      const parsed = parseGithubIssue(raw, { repo, currentVersion, sinceMs });
      if (parsed.skip === "pull_request") { diagnostics.pullRequest++; continue; }
      if (parsed.skip === "missing_label") { diagnostics.missingLabel++; continue; }
      if (parsed.error || parsed.skip) { diagnostics.badIssue++; continue; }
      issues.push(parsed.issue);
    }
    const linkNext = parseNextLink(getHeader(res && res.headers, "link"));
    const validLink = linkNext && linkNext.startsWith(`${GITHUB_API}/`) ? linkNext : null;
    let next = null;
    if (pages < maxPages) {
      if (validLink) next = validLink;
      else if (data.length >= perPage) next = `${firstUrl}${firstUrl.includes("?") ? "&" : "?"}page=${pages + 1}`;
    } else if (validLink || data.length >= perPage) diagnostics.pagesTruncated = true;
    url = next;
  }
  const counts = summarizeGithub(issues);
  const ok = errorCode === null;
  return { ...base, ...counts, ok, partial, error, errorCode, issues, pages, fetched, diagnostics };
}

/** Parse local auto-feedback state text. Only whitelisted metadata is returned; draftFile is never read or kept. */
export function parseLocalStateText(text, { repo = GITHUB_REPO } = {}) {
  const base = { ok: false, exists: true, missing: false, enabled: null, error: null, diagnostics: { badRecords: 0, unkeyed: 0 }, records: [], counts: {} };
  let root;
  try { root = JSON.parse(String(text ?? "").replace(/^\uFEFF/, "")); } catch { return { ...base, error: "invalid_json" }; }
  if (!isPlainObject(root)) return { ...base, error: "invalid_state" };
  const enabled = typeof root.enabled === "boolean" ? root.enabled : null;
  const raw = root.records;
  const entries = [];
  if (raw === undefined || raw === null) { /* empty records */ }
  else if (Array.isArray(raw)) { for (const rec of raw) entries.push([null, rec]); }
  else if (isPlainObject(raw)) { for (const [k, rec] of Object.entries(raw)) entries.push([k, rec]); }
  else return { ...base, enabled, error: "invalid_records" };
  const diagnostics = { badRecords: 0, unkeyed: 0 };
  const records = [];
  for (const [key, rec] of entries) {
    if (!isPlainObject(rec)) { diagnostics.badRecords++; continue; }
    const fingerprint = normalizeFingerprint(rec.fingerprint) || normalizeFingerprint(key);
    if (!fingerprint) diagnostics.unkeyed++;
    const status = typeof rec.status === "string" && /^[a-z][a-z0-9_]{0,23}$/.test(rec.status) ? rec.status : "unknown";
    records.push({
      fingerprint,
      module: MODULES.includes(rec.module) ? rec.module : "unknown",
      kind: KINDS.includes(rec.kind) ? rec.kind : "unknown",
      manual: rec.manual === true,
      status,
      attempts: toCount(rec.attempts),
      rateRetries: toCount(rec.rateRetries),
      labelAttempts: toCount(rec.labelAttempts),
      issueNumber: Number.isInteger(rec.issueNumber) && rec.issueNumber > 0 ? rec.issueNumber : null,
      issueUrl: safeIssueUrl(rec.issueUrl, repo),
      lastError: safeLastError(rec.lastError),
      createdAt: toIso(rec.createdAt),
      updatedAt: toIso(rec.updatedAt),
      lastAttemptAt: toIso(rec.lastAttemptAt),
      uploadedAt: toIso(rec.uploadedAt),
      nextRetryAt: toIso(rec.nextRetryAt),
      repostNotBefore: toIso(rec.repostNotBefore),
    });
  }
  const counts = {};
  for (const r of records) counts[r.status] = (counts[r.status] || 0) + 1;
  return { ok: true, exists: true, missing: false, enabled, error: null, diagnostics, records, counts };
}

/** Read local state read-only. `readState(file)` is injectable; defaults to fs.readFileSync(file, "utf8"). */
export function readLocalState(file, { repo = GITHUB_REPO, readState } = {}) {
  const reader = typeof readState === "function" ? readState : (f) => fs.readFileSync(f, "utf8");
  let text;
  try { text = reader(file); }
  catch (e) {
    if (e && e.code === "ENOENT") return { ok: true, exists: false, missing: true, file, enabled: null, error: null, diagnostics: { badRecords: 0, unkeyed: 0 }, records: [], counts: {} };
    return { ok: false, exists: false, missing: false, file, enabled: null, error: "read_error", diagnostics: { badRecords: 0, unkeyed: 0 }, records: [], counts: {} };
  }
  const parsed = parseLocalStateText(text, { repo });
  return { ...parsed, file };
}

/** Merge GitHub issues and local records by fingerprint (union); returns rows sorted keyed-first. */
export function buildUnified(githubIssues, localRecords, { githubOk = true } = {}) {
  const groups = new Map();
  let unkeyedGithub = 0; let unkeyedLocal = 0;
  for (const issue of githubIssues) {
    if (issue.fingerprint) {
      let g = groups.get(issue.fingerprint);
      if (!g) { g = { fingerprint: issue.fingerprint, github: [], local: [] }; groups.set(issue.fingerprint, g); }
      g.github.push(issue);
    } else {
      unkeyedGithub++;
      groups.set(`unkeyed:gh:${issue.number}`, { fingerprint: null, github: [issue], local: [], unkeyed: true });
    }
  }
  localRecords.forEach((rec, i) => {
    if (rec.fingerprint) {
      let g = groups.get(rec.fingerprint);
      if (!g) { g = { fingerprint: rec.fingerprint, github: [], local: [] }; groups.set(rec.fingerprint, g); }
      g.local.push(rec);
    } else {
      unkeyedLocal++;
      groups.set(`unkeyed:local:${i}`, { fingerprint: null, github: [], local: [rec], unkeyed: true });
    }
  });
  const rows = [];
  for (const [key, g] of groups) {
    g.github.sort((a, b) => a.number - b.number);
    const ghOpen = g.github.some((i) => i.state === "open");
    const localHasIssue = g.local.some((r) => r.issueNumber || r.issueUrl || r.status === "uploaded");
    let category;
    if (g.github.length > 0) category = ghOpen ? "github_open" : "github_closed";
    else if (localHasIssue) category = githubOk === false ? "local_uploaded_unverified" : "local_only_uploaded";
    else {
      const st = g.local.map((r) => r.status);
      if (st.some((s) => RETRY_STATUSES.includes(s))) category = "local_only_failed";
      else if (st.some((s) => ["pending", "uploading", "drafted"].includes(s))) category = "local_only_pending";
      else category = "local_only_unknown";
    }
    const issueNumber = (g.local.find((r) => r.issueNumber) || {}).issueNumber ?? (g.github[0] ? g.github[0].number : null);
    rows.push({
      key,
      fingerprint: g.fingerprint,
      github: g.github,
      local: g.local,
      category,
      oldVersion: g.github.some((i) => i.oldVersion === true),
      duplicate: g.github.length > 1,
      unkeyed: g.unkeyed === true,
      githubNumbers: g.github.map((i) => i.number),
      localStatuses: g.local.map((r) => r.status),
      attempts: g.local.reduce((m, r) => Math.max(m, r.attempts || 0), 0),
      issueNumber,
    });
  }
  rows.sort((a, b) => {
    if (a.unkeyed !== b.unkeyed) return a.unkeyed ? 1 : -1;
    return String(a.key).localeCompare(String(b.key));
  });
  return { rows, unkeyedGithub, unkeyedLocal };
}

/** Review hints for open issues (candidates only; final classification is human/executor work). */
export function buildReviewHints(unifiedRows, githubIssues, { currentVersion = CURRENT_PLUGIN_VERSION } = {}) {
  const hints = [];
  for (const issue of githubIssues) {
    if (issue.state !== "open") continue;
    const row = unifiedRows.find((r) => r.github.includes(issue));
    const list = [];
    if (row && row.duplicate) list.push("duplicate 候选（同指纹多个 issue，需人工确认）");
    const transient = ["server", "timeout", "network", "rate_limit"].includes(issue.errorClass) || issue.kind === "timeout";
    if (transient) list.push("transient_upstream 候选（server/timeout 类，需复核是否为一次性上游故障）");
    const legacy = typeof issue.pluginVersion === "string" && LEGACY_STALE_VERSIONS.includes(issue.pluginVersion);
    if (legacy && issue.isNew === false && issue.isUpdated === false) list.push("stale_old_version 候选（冻结遗留版本且窗口内无新上报，需复核）");
    else if (issue.oldVersion) list.push("old_version（非冻结 stale 清单版本或窗口内有新上报，不自动建议 stale，需人工按五类判定）");
    if (issue.pluginVersion === currentVersion) list.push("fixed_candidate 候选（当前版本上报，需当前版本代码/测试复核）");
    if (list.length === 0) list.push("needs_repro 候选（信息不足/未知错误，需当前版本复现）");
    hints.push({
      number: issue.number, fingerprint: issue.fingerprint, pluginVersion: issue.pluginVersion,
      errorClass: issue.errorClass, httpStatus: issue.httpStatus, kind: issue.kind, module: issue.module,
      hints: list,
      suggestedAction: "待人工复核后定：comment / close / keep-open / wait（任何评论/关闭/打标签须用户明确批准）",
    });
  }
  return hints;
}

/** All local failure records (with or without an issue number) are retry/label-repair candidates. */
export function buildRetryCandidates(localRecords) {
  return localRecords.filter((r) => RETRY_STATUSES.includes(r.status)).map((r) => {
    const hasIssue = Boolean(r.issueNumber || r.issueUrl);
    return {
      fingerprint: r.fingerprint, status: r.status, module: r.module, kind: r.kind, manual: r.manual,
      attempts: r.attempts, lastError: r.lastError, issueNumber: r.issueNumber, issueUrl: r.issueUrl,
      updatedAt: r.updatedAt, nextRetryAt: r.nextRetryAt, hasIssue,
      suggestedAction: hasIssue
        ? "标签核对/修复候选（带 Issue 号，可能只需补标签/修复；不自动重试，需用户批准后另行走上传器人工流程）"
        : "补传候选（无 Issue 号；不自动重试，需用户批准后另行补传）",
    };
  }).sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")) || String(a.fingerprint || "").localeCompare(String(b.fingerprint || "")));
}

export function buildOtherPending(localRecords) {
  return localRecords.filter((r) => PENDING_STATUSES.includes(r.status)).map((r) => ({
    fingerprint: r.fingerprint, status: r.status, module: r.module, kind: r.kind, attempts: r.attempts,
    lastError: r.lastError, issueNumber: r.issueNumber, issueUrl: r.issueUrl, updatedAt: r.updatedAt, nextRetryAt: r.nextRetryAt,
  }));
}

function countBy(list, fn) {
  const out = {};
  for (const item of list) {
    const k = fn(item);
    if (k === null || k === undefined || k === "") continue;
    out[k] = (out[k] || 0) + 1;
  }
  return out;
}

function buildDecisions({ summary, github, local, retryCandidates }) {
  const decisions = [];
  if (retryCandidates.length > 0) {
    const withIssue = retryCandidates.filter((c) => c.hasIssue).length;
    const noIssue = retryCandidates.length - withIssue;
    decisions.push({
      type: "local_failed_retry",
      text: `本地失败记录 ${retryCandidates.length} 条（无 Issue 号的补传候选 ${noIssue} 条、带 Issue 号的标签核对/修复候选 ${withIssue} 条）：是否批准补传/标签核对/重试？本次不自动重试，需用户批准后另行处理。`,
    });
  }
  if (summary.githubOpen > 0) {
    decisions.push({
      type: "old_issues_review",
      text: `GitHub open issue ${summary.githubOpen} 条（其中旧版本 ${summary.oldVersionOpen} 条）待复核：请人工/周报执行者按冻结流程分级并给出处置建议（comment / close / keep-open / wait）；任何评论/关闭/打标签须用户明确批准。`,
    });
  }
  if (github.ok === false && github.skipped !== true) {
    decisions.push({
      type: "github_unavailable",
      text: `GitHub 段不可用（${github.errorCode || github.error || "error"}）：本地段已生成；请检查 token（PRW_FEEDBACK_TOKEN_FILE / 桌面 token / gh auth）、网络或限流后重跑。`,
    });
  }
  if (summary.localUploadedUnverified > 0) {
    decisions.push({
      type: "local_uploaded_unverified",
      text: `本地有 ${summary.localUploadedUnverified} 条已上传记录因 GitHub 段不可用未能核对，待 GitHub 可用后复核。`,
    });
  }
  if (local.missing) {
    decisions.push({
      type: "local_state_missing",
      text: `本地 state 缺失（${local.file}）：本地段为空；如路径不同请用 --local-state 指定。`,
    });
  }
  return decisions;
}

const BOUNDARIES = Object.freeze([
  "只读：仅向 GitHub 发 GET 请求；不 POST/PATCH/PUT/DELETE；不评论、不关闭、不打标签、不编辑 issue。",
  "不自动重试上传、不补传、不修改本地 state 或任何其他文件（--out 仅写指定报告文件）。",
  "不读取 draftFile/草稿内容或其他文件；仅只读本地 state 文件与仓库 package.json 版本号。",
  "输出仅元数据（指纹/模块/类型/状态/issue 号/标签/版本/环境白名单/错误码/时间/尝试次数）；不输出 issue body 自由文本或本地草稿内容。",
  "token 仅从 defaultTokenProvider 渠道（env PRW_FEEDBACK_TOKEN_FILE → 桌面 token → gh auth）内存读取；所有输出/错误已脱敏，不打印 token 或凭据。",
  "GitHub 无 token/401/403/429/网络错误/超时 → 标注原因并继续本地段；本地 state 缺失 → 标注缺失，不报错；退出码 0 报告生成、2 参数错误、1 报告写出失败。",
  "任何评论/关闭/打标签/补传/自动关闭均须用户明确批准；默认只读；可选自动关闭默认关闭、本工具不实现。",
  "本工具为开发辅助，按现状（as is）提供，不保证结果。",
]);

function resolveNowMs(now) {
  try {
    let v = now;
    if (typeof v === "function") v = v();
    if (v instanceof Date) { const t = v.getTime(); return Number.isFinite(t) ? t : Date.now(); }
    if (typeof v === "number") return Number.isFinite(v) ? v : Date.now();
    if (typeof v === "string") { const t = Date.parse(v); return Number.isFinite(t) ? t : Date.now(); }
  } catch { /* fall through */ }
  return Date.now();
}

/** Main read-only entry: fetch GitHub (bounded GET), read local state, merge, summarize. */
export async function buildTriageReport(options = {}) {
  const repo = typeof options.repo === "string" && options.repo ? options.repo : GITHUB_REPO;
  const currentVersion = options.currentVersion || CURRENT_PLUGIN_VERSION;
  const sinceDays = options.sinceDays === undefined ? DEFAULT_SINCE_DAYS : options.sinceDays;
  const nowMs = resolveNowMs(options.now);
  const sinceMs = nowMs - sinceDays * DAY_MS;
  const env = options.env || process.env;
  const localStateFile = options.localStateFile || path.join(defaultPrwHome(env), "auto-feedback.json");
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const tokenProvider = options.tokenProvider || (() => defaultTokenProvider());
  const noGithub = options.noGithub === true || options.github === false;
  const readState = options.readState;

  let token = null;
  if (!noGithub) {
    try {
      const t = await Promise.resolve(tokenProvider());
      if (t && typeof t.token === "string" && t.token) token = { token: t.token, source: typeof t.source === "string" ? t.source : "unknown" };
    } catch { token = null; }
  }
  let github;
  if (noGithub) {
    github = emptyGithub(repo, { skipped: true, error: "skipped_by_flag", errorCode: "skipped_by_flag" });
  } else if (!token) {
    github = emptyGithub(repo, { error: "缺少 GitHub token（PRW_FEEDBACK_TOKEN_FILE / 桌面 token / gh auth 均不可用）；本地段已生成。", errorCode: "missing_token" });
  } else {
    github = await fetchGithubIssues({ repo, token, currentVersion, sinceMs, fetchImpl, maxPages: options.maxPages, perPage: options.perPage, requestTimeoutMs: options.requestTimeoutMs });
  }
  const local = readLocalState(localStateFile, { repo, readState });
  const { rows: unified, unkeyedGithub, unkeyedLocal } = buildUnified(github.issues, local.records, { githubOk: github.ok === true });
  const reviewHints = buildReviewHints(unified, github.issues, { currentVersion });
  const retryCandidates = buildRetryCandidates(local.records);
  const otherLocalPending = buildOtherPending(local.records);

  const keyed = unified.filter((r) => !r.unkeyed);
  const environment = { node: {}, electron: {}, platform: {}, arch: {} };
  for (const field of Object.keys(environment)) {
    environment[field] = countBy(github.issues, (i) => (i.environment && i.environment[field]) || "unknown");
  }
  const summary = {
    unifiedFingerprints: keyed.length,
    totalRows: unified.length,
    githubIssues: github.issues.length,
    githubOpen: github.open,
    githubClosed: github.closed,
    windowNew: github.inWindowNew,
    windowUpdated: github.inWindowUpdated,
    oldVersionOpen: github.issues.filter((i) => i.state === "open" && i.oldVersion).length,
    localRecords: local.records.length,
    localFailed: retryCandidates.length,
    retryCandidateCount: retryCandidates.length,
    otherLocalPendingCount: otherLocalPending.length,
    localOnlyFailed: unified.filter((r) => r.category === "local_only_failed").length,
    localOnlyPending: unified.filter((r) => r.category === "local_only_pending").length,
    localOnlyUnknown: unified.filter((r) => r.category === "local_only_unknown").length,
    localOnlyUploaded: unified.filter((r) => r.category === "local_only_uploaded").length,
    localUploadedUnverified: unified.filter((r) => r.category === "local_uploaded_unverified").length,
    duplicateFingerprints: keyed.filter((r) => r.duplicate).length,
    unkeyedGithub,
    unkeyedLocal,
    byKind: countBy(github.issues, (i) => i.kind || "unknown"),
    byModule: countBy(github.issues, (i) => i.module || "unknown"),
    byVersion: countBy(github.issues, (i) => i.pluginVersion || "unknown"),
    byEnvironment: environment,
    localStatus: { ...local.counts },
    pendingDecisions: 0,
  };
  const decisions = buildDecisions({ summary, github, local, retryCandidates });
  summary.pendingDecisions = decisions.length;

  const report = {
    schemaVersion: TRIAGE_SCHEMA_VERSION,
    generator: "dsh-prw/prw-feedback-triage",
    generatedAt: nowPlus8(new Date(nowMs)),
    window: { sinceDays, now: nowPlus8(new Date(nowMs)), since: nowPlus8(new Date(sinceMs)) },
    repo: {
      canonical: GITHUB_REPO, queried: repo,
      deprecated: [...DEPRECATED_REPOS],
      isCanonical: repo === GITHUB_REPO,
      isDeprecated: DEPRECATED_REPOS.includes(repo),
    },
    currentVersion,
    github: { ...github, issues: github.issues },
    local,
    unified,
    reviewHints,
    retryCandidates,
    otherLocalPending,
    decisions,
    summary,
    boundaries: [...BOUNDARIES],
  };
  return scrubDeep(report, token ? token.token : null);
}
/** Alias kept for callers/tests that use the create* naming. */
export const createTriageReport = buildTriageReport;

// ---------------------------------------------------------------------------
// Markdown rendering (Chinese, conclusion first, ten sections)
// ---------------------------------------------------------------------------

function cell(v) {
  const s = v === null || v === undefined || v === "" ? "—" : String(v);
  return s.replace(/\|/g, "\\|").replace(/\r?\n/g, " ").slice(0, 400);
}
function shortTime(iso) {
  if (typeof iso !== "string") return "—";
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(iso);
  return m ? `${m[1]} ${m[2]}Z` : iso;
}
function countsText(obj) {
  const entries = Object.entries(obj || {}).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  return entries.length ? entries.map(([k, v]) => `${k} ${v}`).join(" / ") : "无";
}
function envText(env) {
  if (!env) return "—";
  const parts = [];
  if (env.node) parts.push(`node ${env.node}`);
  if (env.electron) parts.push(`electron ${env.electron}`);
  if (env.platform || env.arch) parts.push(`${env.platform || "?"} ${env.arch || "?"}`);
  return parts.length ? parts.join(" / ") : "—";
}
function errorText(issue) {
  if (!issue.errorClass && issue.httpStatus === null) return "—";
  return `${issue.errorClass || "unknown"}${issue.httpStatus !== null ? ` ${issue.httpStatus}` : ""}`;
}
function table(header, rows) {
  const lines = [`| ${header.join(" | ")} |`, `| ${header.map(() => "---").join(" | ")} |`];
  for (const r of rows) lines.push(`| ${r.join(" | ")} |`);
  return lines;
}

/** Render the ten-section Chinese Markdown report. Pure function; the report is already scrubbed. */
export function renderTriageMarkdown(report) {
  const s = report.summary, gh = report.github, local = report.local, repo = report.repo;
  const L = [];
  L.push("# 自动反馈统一周报（GitHub + 本地）", "");
  L.push(`- 运行时间：${report.generatedAt}`);
  L.push(`- 统计窗口：最近 ${report.window.sinceDays} 天：${report.window.since} → ${report.window.now}`);
  L.push(`- 仓库：\`${repo.queried}\`${repo.isCanonical ? "（canonical）" : repo.isDeprecated ? "（旧仓/历史弃用，仅按显式 --repo 查询）" : "（显式 --repo 指定，非 canonical）"}`);
  L.push(`- 当前插件版本：${report.currentVersion}`, "");

  // 一、结论摘要
  L.push("## 一、结论摘要", "");
  L.push(`- 指纹总数 ${s.unifiedFingerprints}（unkeyed GitHub ${s.unkeyedGithub} / 本地 ${s.unkeyedLocal}）；GitHub open ${s.githubOpen} / closed ${s.githubClosed}（窗口新增 ${s.windowNew} / 更新 ${s.windowUpdated}）；本地失败 ${s.localFailed} 条（无 Issue 的 local_only_failed ${s.localOnlyFailed} 条）；待用户决定 ${s.pendingDecisions} 项。`);
  if (gh.ok === true && s.windowNew === 0 && s.localFailed === 0) L.push("- 本周无新增反馈、无本地失败记录。");
  else if (!gh.ok && !gh.skipped) L.push(`- GitHub 段不可用（${gh.errorCode || gh.error || "error"}），本周新增无法确认；已生成本地段，详见第三节。`);
  else if (s.windowNew === 0 && s.localFailed === 0) L.push("- 本次无新增反馈、无本地失败记录。");
  if (local.missing) L.push("- 本地 state 缺失，本地段为空。");
  L.push("");

  // 二、仓库口径
  L.push("## 二、仓库口径", "");
  L.push(`- canonical 反馈仓库：\`${report.repo.canonical}\`（默认查询该仓库）。`);
  L.push(`- 旧仓 \`${report.repo.deprecated.join("`、`")}\`：历史弃用，不查询、不回退、不写入。`);
  L.push(`- 本次查询：\`${repo.queried}\`。`, "");

  // 三、GitHub 段
  L.push("## 三、GitHub 段", "");
  const ghState = gh.ok ? "ok" : gh.skipped ? "已跳过（--no-github）" : "不可用";
  L.push(`- 状态：${ghState}；错误码：${gh.errorCode || "—"}；说明：${gh.error || "—"}`);
  L.push(`- token：${gh.tokenSource ? `已从 ${gh.tokenSource} 渠道内存读取（不输出值）` : gh.skipped ? "未读取（--no-github）" : "未找到/未读取"}；请求页数 ${gh.pages}；抓取 ${gh.fetched} 条（保留 ${gh.issues.length} 条；open ${gh.open} / closed ${gh.closed}；窗口新增 ${gh.inWindowNew} / 更新 ${gh.inWindowUpdated}）`);
  L.push(`- diagnostics：PR 跳过 ${gh.diagnostics.pullRequest}，缺 label 跳过 ${gh.diagnostics.missingLabel}，坏条目跳过 ${gh.diagnostics.badIssue}${gh.diagnostics.pagesTruncated ? "；已达分页上限（最多 5 页），结果可能不完整" : ""}`);
  if (gh.issues.length > 0) {
    L.push("", ...table(
      ["#", "指纹", "状态", "类型", "模块", "版本", "环境", "错误码", "创建", "更新", "窗口"],
      gh.issues.map((i) => [
        cell(`#${i.number}`), cell(i.fingerprint || "unkeyed"), cell(i.state), cell(i.kind), cell(i.module), cell(i.pluginVersion),
        cell(envText(i.environment)), cell(errorText(i)), cell(shortTime(i.createdAt)), cell(shortTime(i.updatedAt)),
        cell(i.isNew ? "new" : i.isUpdated ? "updated" : "—"),
      ]),
    ));
  } else if (!gh.ok) {
    L.push("", `GitHub 段不可用：${gh.errorCode || "error"}；已继续生成本地段。`);
  } else {
    L.push("", "窗口与存量均无 auto-feedback issue。");
  }
  L.push("");

  // 四、本地段
  L.push("## 四、本地段", "");
  const localState = local.ok ? (local.missing ? "missing（文件不存在，本地段为空，不报错）" : "ok") : `不可用（${local.error}）`;
  L.push(`- 文件：\`${local.file}\`；状态：${localState}；enabled：${local.enabled === null ? "—" : local.enabled}`);
  L.push(`- 记录总数：${s.localRecords}；状态计数：${countsText(local.counts)}`);
  L.push(`- diagnostics：坏条目跳过 ${local.diagnostics.badRecords} 条；无指纹（unkeyed）${local.diagnostics.unkeyed} 条`);
  if (local.records.length > 0) {
    L.push("", ...table(
      ["指纹", "状态", "类型", "模块", "尝试", "错误码", "Issue", "更新时间"],
      local.records.map((r) => [
        cell(r.fingerprint || "unkeyed"), cell(r.status), cell(r.kind), cell(r.module), cell(String(r.attempts)),
        cell(r.lastError), cell(r.issueNumber ? `#${r.issueNumber}` : "—"), cell(shortTime(r.updatedAt)),
      ]),
    ));
  }
  L.push("");

  // 五、统一指纹表
  L.push("## 五、统一指纹表", "");
  if (report.unified.length > 0) {
    L.push(...table(
      ["指纹", "GitHub", "本地", "分类", "旧版本", "重复"],
      report.unified.map((r) => [
        cell(r.fingerprint || "unkeyed"),
        cell(r.github.length ? r.github.map((i) => `#${i.number} ${i.state}`).join(" / ") : "—"),
        cell(r.local.length ? r.local.map((l) => `${l.status}${l.attempts ? ` (尝试 ${l.attempts})` : ""}`).join(" / ") : "—"),
        cell(r.category), cell(r.oldVersion ? "是" : "否"), cell(r.duplicate ? "是" : "否"),
      ]),
    ));
  } else L.push("无记录。");
  L.push("");

  // 六、维度汇总
  L.push("## 六、维度汇总（GitHub issue 口径，含存量）", "");
  L.push(`- 按类型：${countsText(s.byKind)}`);
  L.push(`- 按模块：${countsText(s.byModule)}`);
  L.push(`- 按版本：${countsText(s.byVersion)}`);
  L.push(`- 环境分布：node：${countsText(s.byEnvironment.node)}；electron：${countsText(s.byEnvironment.electron)}；platform：${countsText(s.byEnvironment.platform)}；arch：${countsText(s.byEnvironment.arch)}`);
  L.push(`- 重复指纹：${s.duplicateFingerprints} 个；未归类 unkeyed：GitHub ${s.unkeyedGithub} / 本地 ${s.unkeyedLocal}；本地状态：${countsText(s.localStatus)}`, "");

  // 七、旧 issue 复核与处置建议
  L.push("## 七、旧 issue 复核与处置建议（需人工复核；脚本不自动写）", "");
  if (report.reviewHints.length === 0) L.push("无 open issue。");
  else {
    L.push(...table(
      ["#", "指纹", "版本", "类型 / 错误码", "初步提示（需复核）", "建议动作占位"],
      report.reviewHints.map((h) => [
        cell(`#${h.number}`), cell(h.fingerprint || "unkeyed"), cell(h.pluginVersion || "unknown"),
        cell(`${h.kind} / ${h.errorClass || "unknown"}${h.httpStatus !== null ? ` ${h.httpStatus}` : ""}`),
        cell(h.hints.join("；")), cell(h.suggestedAction),
      ]),
    ));
    L.push("", "- 说明：`fixed_candidate` / `transient_upstream` / `needs_repro` / `stale_old_version` / `duplicate` 只是候选分类，最终由人工/周报执行者按冻结规则复核确定；每条建议须写清理由、当前 0.6.0 代码/测试证据与建议动作（comment / close / keep-open / wait）。");
    L.push("- 复核顺序（按影响）：运行中断 > 进度停滞 > 无上下文未知 > 未绑定超时。");
    L.push("- `stale_old_version` 候选仅限 0.3.0 / 0.4.0-preview.1 且窗口内无新上报；其他旧版本不自动归 stale。");
    L.push("- 任何评论、关闭、打标签均须用户明确批准；本工具不修改 issue。");
  }
  L.push("");

  // 八、本地失败与重试候选
  L.push("## 八、本地失败与重试候选（仅列出，不自动重试）", "");
  if (report.retryCandidates.length === 0) L.push("无本地失败记录。");
  else {
    L.push(...table(
      ["指纹", "状态", "类型", "模块", "尝试", "错误码", "Issue", "候选说明", "更新时间"],
      report.retryCandidates.map((c) => [
        cell(c.fingerprint || "unkeyed"), cell(c.status), cell(c.kind), cell(c.module), cell(String(c.attempts)),
        cell(c.lastError), cell(c.issueNumber ? `#${c.issueNumber}` : "—"), cell(c.hasIssue ? "标签核对/修复候选（带 Issue 号）" : "补传候选（无 Issue 号）"), cell(shortTime(c.updatedAt)),
      ]),
    ));
  }
  L.push(`- 说明：重试/补传/标签核对属于对外写入或状态变更，需用户明确批准后另行处理；本次不自动重试上传，也不写本地 state。`);
  L.push(`- 其他非失败类本地记录（不在重试候选内）：${report.otherLocalPending.length} 条${report.otherLocalPending.length ? `（${countsText(countBy(report.otherLocalPending, (r) => r.status))}）` : ""}；\`unknown_outcome\` 需人工核对是否已创建，\`pending/uploading/drafted\` 由上传器流程处理。`, "");

  // 九、待用户决定
  L.push("## 九、待用户决定", "");
  if (report.decisions.length === 0) L.push("无待决定事项。");
  else report.decisions.forEach((d, i) => L.push(`${i + 1}. [${d.type}] ${d.text}`));
  L.push("");

  // 十、只读 / 鉴权 / 边界
  L.push("## 十、只读 / 鉴权 / 边界", "");
  L.push("- 只读：仅发 GET 请求；不评论、不关闭、不打标签、不编辑 issue；不自动重试上传；不修改本地 state 或任何其他文件（`--out` 仅写本报告文件）。");
  L.push("- 不读取 draftFile/草稿内容或其他文件；只输出元数据（指纹/模块/类型/状态/issue 号/标签/版本/环境白名单/错误码/时间/尝试次数），不输出 issue body 自由文本或本地草稿内容。");
  L.push(`- 鉴权：token 仅从 defaultTokenProvider 渠道（env \`PRW_FEEDBACK_TOKEN_FILE\` → 桌面 token → gh auth）内存读取，来源：${gh.tokenSource || (gh.skipped ? "未读取（--no-github）" : "未找到")}；所有输出与错误已脱敏，不打印 token/凭据。`);
  L.push("- 降级：GitHub 无 token/401/403/429/网络错误/超时 → 标注原因并继续本地段；本地 state 缺失 → 标注缺失，不报错；退出码 0 报告生成、2 参数错误、1 报告写出失败。");
  L.push("- 不自动写：旧 issue 评论/关闭/打标签、本地补传/重试、可选自动关闭（默认关闭）均须用户明确批准。");
  L.push("- 本工具为开发辅助，按现状（as is）提供，不保证结果。", "");
  return L.join("\n");
}

/** CLI-facing helper: resolve the default local state path under $DSH_HOME/prw (see defaultPrwHome). */
export function defaultLocalStateFile(env = process.env) {
  return path.join(defaultPrwHome(env), "auto-feedback.json");
}
