// Evidence pool: read-only projection of SUMMARIES.jsonl refs + EVIDENCE-MANIFEST.json.
// Host-side validation + observation only; file contents are never returned, external URLs are never fetched.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { parseJsonText, stripJsonText } from "./prw-json-compat.mjs";

export const MANIFEST_FILE = "EVIDENCE-MANIFEST.json";
export const SUMMARIES_FILE = "SUMMARIES.jsonl";
export const MAX_MANIFEST_BYTES = 512 * 1024;
export const MAX_MANIFEST_ITEMS = 500;
export const MAX_SUMMARY_LINES = 1000;
export const MAX_SUMMARY_TEXT = 1200;
export const OCTET = "application/octet-stream";
const LABEL_MAX = 160;

/** Risk classification is fail-closed: every local type is treated as active/full-warning
 * until a real preview probe for that type is recorded by PRW/WH. Passive list is empty today. */
export const PASSIVE_VERIFIED_TYPES = Object.freeze([]);

export function normalizeRelPath(value) {
  if (typeof value !== "string") return null;
  let p = value.replace(/\\/g, "/").trim();
  if (!p || p.length > 1024) return null;
  if (p.startsWith("/") || /^[A-Za-z]:/.test(p) || p.startsWith("//")) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(p)) return null;
  const segs = p.split("/");
  if (segs.some(s => !s || s === "." || s === ".." || s.endsWith(".") || s.endsWith(" "))) return null;
  return segs.join("/");
}

export function safeHttpUrl(value) {
  if (typeof value !== "string" || value.length > 2048) return null;
  let u;
  try { u = new URL(value); } catch { return null; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  if (u.username || u.password) return null;
  if (!u.hostname) return null;
  return u.href;
}

export function displayUrl(href) {
  try { const u = new URL(href); return u.origin + (u.pathname === "/" ? "" : u.pathname); } catch { return ""; }
}

export function canonicalKey(loc) {
  if (!loc || typeof loc !== "object") return null;
  if (loc.kind === "file") {
    const p = normalizeRelPath(loc.path);
    if (!p || (loc.scope !== "task" && loc.scope !== "workspace")) return null;
    return `file:${loc.scope}:${p}`;
  }
  if (loc.kind === "url") {
    const u = safeHttpUrl(loc.url);
    return u ? `url:${u}` : null;
  }
  return null;
}

export function canonicalKeyOfRef(ref) {
  return canonicalKey(ref);
}

export function workspacePathFor(taskId, scope, relPath) {
  return scope === "task" ? `.dsh/tasks/${taskId}/${relPath}` : relPath;
}

function cleanLabel(v, fallback) {
  if (typeof v !== "string") return fallback;
  const s = v.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, LABEL_MAX);
  return s || fallback;
}

function cleanSummary(v) {
  if (typeof v !== "string") return null;
  const s = v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ").trim();
  return s ? s.slice(0, 600) : null;
}

/** Validate one manifest item. Returns {ok:true,item} or {ok:false,id,reason}. */
export function validateManifestItem(raw, seenIds) {
  if (!raw || typeof raw !== "object") return { ok: false, reason: "item must be an object" };
  if (typeof raw.id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/.test(raw.id)) return { ok: false, reason: "invalid id" };
  if (seenIds.has(raw.id)) return { ok: false, id: raw.id, reason: "duplicate id" };
  if (raw.kind === "file") {
    const p = normalizeRelPath(raw.path);
    if (!p || (raw.scope !== "task" && raw.scope !== "workspace")) return { ok: false, id: raw.id, reason: "invalid file location" };
    if (raw.line !== undefined && !(Number.isInteger(raw.line) && raw.line > 0)) return { ok: false, id: raw.id, reason: "invalid line" };
    return { ok: true, item: { ...raw, id: raw.id, kind: "file", scope: raw.scope, path: p, label: cleanLabel(raw.label, p.split("/").pop() || raw.id) } };
  }
  if (raw.kind === "url") {
    const u = safeHttpUrl(raw.url);
    if (!u) return { ok: false, id: raw.id, reason: "invalid url" };
    return { ok: true, item: { ...raw, id: raw.id, kind: "url", url: u, label: cleanLabel(raw.label, displayUrl(u) || raw.id) } };
  }
  return { ok: false, id: raw.id, reason: "unsupported kind" };
}

export function loadManifest(taskDir) {
  const file = path.join(taskDir, MANIFEST_FILE);
  let stat;
  try { stat = fs.statSync(file); } catch (e) { if (e && e.code === "ENOENT") return { status: "missing", items: [], errors: [] }; return { status: "invalid", items: [], errors: ["manifest unreadable"] }; }
  if (!stat.isFile() || stat.size > MAX_MANIFEST_BYTES) return { status: "invalid", items: [], errors: ["manifest too large or not a regular file"] };
  let data;
  try {
    const parsed = parseJsonText(fs.readFileSync(file, "utf8"));
    if (!parsed.ok) return { status: "invalid", items: [], errors: [`manifest is not valid JSON（${parsed.error}）`] };
    data = parsed.value;
  } catch { return { status: "invalid", items: [], errors: ["manifest unreadable"] }; }
  if (!data || typeof data !== "object" || data.schemaVersion !== 1 || !Array.isArray(data.items) || data.items.length > MAX_MANIFEST_ITEMS) {
    return { status: "invalid", items: [], errors: ["manifest schema invalid"] };
  }
  const items = []; const errors = []; const seenIds = new Set(); const seenLoc = new Set();
  for (const raw of data.items) {
    const v = validateManifestItem(raw, seenIds);
    if (!v.ok) { errors.push({ id: raw && typeof raw.id === "string" ? raw.id : null, reason: v.reason }); continue; }
    const k = canonicalKey(v.item);
    if (!k || seenLoc.has(k)) { errors.push({ id: v.item.id, reason: "duplicate or invalid canonical location" }); continue; }
    seenIds.add(v.item.id); seenLoc.add(k); items.push(v.item);
  }
  return { status: "ok", items, errors, revision: Number.isFinite(data.revision) ? data.revision : null, updated: typeof data.updated === "string" ? data.updated : null };
}

/** Read SUMMARIES.jsonl as an append-only list of summary cards; never throws.
 * Tolerates a UTF-8 BOM and CR/CRLF/LF endings; unusable lines are reported with their physical
 * line number and a sanitized reason (never the raw line, which may hold sensitive text). */
export function loadSummaries(taskDir) {
  const file = path.join(taskDir, SUMMARIES_FILE);
  let raw;
  try { raw = fs.readFileSync(file, "utf8"); } catch (e) { if (e && e.code === "ENOENT") return { status: "missing", lines: [], errors: [] }; return { status: "invalid", lines: [], errors: ["summaries unreadable"] }; }
  // Strip only the leading BOM before splitting so reported line numbers stay physical file lines.
  const rawLines = String(raw).replace(/^\uFEFF+/, "").split(/\r\n|\r|\n/).map((text, idx) => ({ text: stripJsonText(text), line: idx + 1 })).filter(l => l.text);
  if (rawLines.length > MAX_SUMMARY_LINES) return { status: "invalid", lines: [], errors: ["too many summary lines"] };
  const lines = []; const errors = [];
  for (const { text, line } of rawLines) {
    const parsed = parseJsonText(text);
    if (!parsed.ok) { errors.push({ line, reason: parsed.error }); continue; }
    const obj = parsed.value;
    if (!obj || typeof obj !== "object" || Array.isArray(obj) || typeof obj.id !== "string" || !obj.id) { errors.push({ line, reason: "summary id required" }); continue; }
    lines.push({
      id: obj.id.slice(0, 80),
      ts: typeof obj.ts === "string" ? obj.ts.slice(0, 40) : null,
      text: typeof obj.text === "string" ? obj.text.slice(0, MAX_SUMMARY_TEXT) : "",
      refs: Array.isArray(obj.refs) ? obj.refs : [],
    });
  }
  return { status: errors.length && !lines.length ? "invalid" : "ok", lines, errors };
}

/** Validate one summary ref. Only objects with a self-contained location are valid (E-R1). */
export function validateRef(ref) {
  if (!ref || typeof ref !== "object" || Array.isArray(ref)) return { valid: false, reason: "旧格式/缺少自含定位，不可直达" };
  if (ref.kind === "file") {
    const p = normalizeRelPath(ref.path);
    if (!p || (ref.scope !== "task" && ref.scope !== "workspace")) return { valid: false, reason: "缺少有效文件定位，不可直达" };
    if (ref.line !== undefined && !(Number.isInteger(ref.line) && ref.line > 0)) return { valid: false, reason: "行号非法" };
    return { valid: true, loc: { kind: "file", scope: ref.scope, path: p }, line: ref.line, label: cleanLabel(ref.label, p.split("/").pop() || "证据"), evidenceId: typeof ref.evidenceId === "string" ? ref.evidenceId : null };
  }
  if (ref.kind === "url") {
    const u = safeHttpUrl(ref.url);
    if (!u) return { valid: false, reason: "URL 非法（仅接受无凭据的 http/https）" };
    return { valid: true, loc: { kind: "url", url: u }, label: cleanLabel(ref.label, displayUrl(u) || "外部链接"), evidenceId: typeof ref.evidenceId === "string" ? ref.evidenceId : null };
  }
  return { valid: false, reason: "不支持的引用类型，不可直达" };
}

function isInside(rootReal, candidateReal) {
  const rel = path.relative(rootReal, candidateReal);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

/** Observe one local file location safely. Never returns content. */
export function observeFile({ workspaceDir, taskId, scope, relPath, baseline, signal }) {
  const obs = { state: "blocked", reason: null, bytes: null, modifiedAt: null, observedAt: new Date().toISOString(), baselineState: "unknown", sha256Match: null };
  if (!signal || typeof signal !== "string" || !signal.startsWith("file:")) { obs.reason = "invalid location"; return obs; }
  const root = scope === "task" ? path.join(workspaceDir, ".dsh", "tasks", taskId) : workspaceDir;
  const rootAbs = path.resolve(root);
  const candidate = path.resolve(rootAbs, relPath);
  if (!candidate.startsWith(rootAbs + path.sep)) { obs.reason = "escapes allowed root"; return obs; }
  let lst;
  try { lst = fs.lstatSync(candidate); }
  catch (e) {
    if (e && e.code === "ENOENT") { obs.state = "missing"; obs.reason = "原文缺失"; } else { obs.state = "unreadable"; obs.reason = "暂不可读"; }
    return obs;
  }
  if (lst.isSymbolicLink()) { obs.reason = "符号链接不接受（仅普通文件）"; return obs; }
  if (!lst.isFile()) { obs.reason = "不是普通文件"; return obs; }
  let realRoot, realCandidate;
  try { realRoot = fs.realpathSync(rootAbs); realCandidate = fs.realpathSync(candidate); } catch { obs.state = "unreadable"; obs.reason = "暂不可读"; return obs; }
  if (!isInside(realRoot, realCandidate)) { obs.reason = "realpath escapes allowed root"; return obs; }
  try { fs.accessSync(realCandidate, fs.constants.R_OK); } catch { obs.state = "unreadable"; obs.reason = "暂不可读（权限）"; return obs; }
  obs.state = "present"; obs.reason = null;
  obs.bytes = lst.size; obs.modifiedAt = new Date(lst.mtimeMs).toISOString();
  if (baseline && typeof baseline === "object") {
    if (Number.isFinite(baseline.bytes) || typeof baseline.sha256 === "string") {
      let mismatch = false;
      if (Number.isFinite(baseline.bytes) && baseline.bytes !== lst.size) mismatch = true;
      if (typeof baseline.sha256 === "string") {
        try {
          const h = crypto.createHash("sha256").update(fs.readFileSync(realCandidate)).digest("hex");
          obs.sha256Match = h === baseline.sha256.toLowerCase();
          if (!obs.sha256Match) mismatch = true;
        } catch { obs.sha256Match = null; }
      }
      if (typeof baseline.sha256 === "string" && obs.sha256Match === null && !(Number.isFinite(baseline.bytes) && baseline.bytes !== lst.size)) obs.baselineState = "unknown";
      else obs.baselineState = mismatch ? "changed" : "match";
    } else obs.baselineState = "none";
  } else obs.baselineState = "none";
  return obs;
}

/** Build the safe evidence view for one task. Never throws on bad evidence data. */
export function resolveEvidence({ workspaceDir, taskId, now = () => new Date() }) {
  const ws = path.resolve(workspaceDir);
  const taskDir = path.join(ws, ".dsh", "tasks", taskId);
  const manifest = loadManifest(taskDir);
  const summaries = loadSummaries(taskDir);
  const entries = new Map();
  const order = [];
  const ensure = (key, init) => {
    if (entries.has(key)) return entries.get(key);
    const e = init(); entries.set(key, e); order.push(key); return e;
  };
  const byId = new Map();
  const tombstoneLocations = new Map();
  if (manifest.status === "ok") {
    for (const m of manifest.items) {
      const key = canonicalKey(m);
      if (key) byId.set(m.id, { key, item: m });
      if (key && typeof m.withdrawnAt === "string" && m.withdrawnAt) tombstoneLocations.set(key, m);
    }
  }
  const manifestStatus = manifest.status; // "ok" | "missing" | "invalid"
  const manifestKnown = manifestStatus === "ok";
  const addManifestItem = (m) => {
    const key = canonicalKey(m);
    const withdrawn = typeof m.withdrawnAt === "string" && m.withdrawnAt.length > 0;
    const title = cleanLabel(m.title ?? m.label, m.kind === "url" ? displayUrl(m.url) || "外部链接" : String(m.path).split("/").pop() || m.id);
    const e = ensure(key, () => ({
      key, title, summary: cleanSummary(m.summary), kind: m.kind, scope: m.scope, path: m.path, url: m.url, displayUrl: m.kind === "url" ? displayUrl(m.url) : undefined,
      line: null, label: cleanLabel(m.label, title), category: ["original", "artifact", "external"].includes(m.category) ? m.category : "artifact",
      registeredBy: typeof m.registeredBy === "string" ? cleanLabel(m.registeredBy, "unknown") : null,
      registeredAt: typeof m.registeredAt === "string" ? m.registeredAt.slice(0, 40) : null,
      baseline: m.baseline && typeof m.baseline === "object" ? { bytes: Number.isFinite(m.baseline.bytes) ? m.baseline.bytes : undefined, sha256: typeof m.baseline.sha256 === "string" ? m.baseline.sha256.slice(0, 64) : undefined } : null,
      withdrawn: withdrawn ? { at: m.withdrawnAt.slice(0, 40), by: typeof m.withdrawnBy === "string" ? cleanLabel(m.withdrawnBy, "unknown") : null, reason: typeof m.withdrawReason === "string" ? cleanLabel(m.withdrawReason, "") : null } : null,
      manifestItem: m, manifestOnly: true, refs: [], evidenceIds: new Set([m.id]),
      manifestNote: null, idIssue: null, refLine: null, refLabel: null, invalidRef: null,
    }));
    return e;
  };
  if (manifest.status === "ok") for (const m of manifest.items) addManifestItem(m);
  const refEntries = [];
  for (const s of summaries.lines) {
    s.refs.forEach((ref, idx) => {
      const v = validateRef(ref);
      if (!v.valid) {
        const key = `invalid:${s.id}:${idx}`;
        const e = ensure(key, () => ({
          key, title: cleanLabel(ref && typeof ref === "object" ? (ref.label ?? ref.evidenceId ?? ref.path ?? ref.url) : (typeof ref === "string" ? ref : null), "未命名引用"),
          summary: null, kind: "invalid", category: "artifact", registeredBy: null, registeredAt: null, baseline: null, withdrawn: null, manifestItem: null, manifestOnly: false,
          refs: [], evidenceIds: new Set(), manifestNote: null, idIssue: null, invalidRef: { summaryId: s.id, reason: v.reason },
          refLabel: null, refLine: null,
        }));
        e.refs.push({ summaryId: s.id, ts: s.ts, text: (s.text || "").slice(0, 200), label: e.title, reason: v.reason });
        return;
      }
      const key = canonicalKey(v.loc);
      optsFor(key, v, s, idx);
    });
  }
  function optsFor(key, v, s, idx, unused) {
    const mById = v.evidenceId ? byId.get(v.evidenceId) : null;
    const locTomb = tombstoneLocations.get(key) || null;
    const idConflict = Boolean(v.evidenceId && manifestKnown && (!mById || mById.key !== key));
    const idMissing = Boolean(v.evidenceId && manifestKnown && !mById);
    let e = entries.get(key);
    if (!e) {
      const withdrawn = !manifestKnown ? null : (locTomb ? { at: String(locTomb.withdrawnAt).slice(0, 40), by: typeof locTomb.withdrawnBy === "string" ? cleanLabel(locTomb.withdrawnBy, "unknown") : null, reason: typeof locTomb.withdrawReason === "string" ? cleanLabel(locTomb.withdrawReason, "") : null } : null);
      const title = v.label;
      e = ensure(key, () => ({
        key, title, summary: null, kind: v.loc.kind, scope: v.loc.scope, path: v.loc.path, url: v.loc.url, displayUrl: v.loc.kind === "url" ? displayUrl(v.loc.url) : undefined,
        line: null, label: v.label, category: v.loc.kind === "url" ? "external" : "artifact", registeredBy: null, registeredAt: null, baseline: null,
        withdrawn, manifestItem: null, manifestOnly: false, refs: [], evidenceIds: new Set(), manifestNote: null, idIssue: null, invalidRef: null, refLine: null, refLabel: null,
      }));
    }
    if (!e.refs.some(r => r.summaryId === s.id && r.refIndex === idx)) e.refs.push({ summaryId: s.id, ts: s.ts, text: (s.text || "").slice(0, 200), label: v.label, refIndex: idx, reason: null });
    if (v.evidenceId) {
      if (manifestKnown) {
        if (idMissing) e.idIssue = e.idIssue || "id_not_found";
        else if (idConflict) e.idIssue = e.idIssue || "id_location_mismatch";
        else e.evidenceIds.add(v.evidenceId);
      } else {
        e.manifestNote = "清单暂不可读，关联/撤下/基线未知";
        e.evidenceIds.add(v.evidenceId);
      }
    }
    if (mById && mById.key === key) e.evidenceIds.add(v.evidenceId);
    if (locTomb && manifestKnown) e.withdrawn = e.withdrawn || { at: String(locTomb.withdrawnAt).slice(0, 40), by: typeof locTomb.withdrawnBy === "string" ? cleanLabel(locTomb.withdrawnBy, "unknown") : null, reason: typeof locTomb.withdrawReason === "string" ? cleanLabel(locTomb.withdrawReason, "") : null };
    if (!manifestKnown && manifestStatus !== "ok") e.withdrawn = null;
    if (!e.summary && e.manifestItem) e.summary = cleanSummary(e.manifestItem.summary);
    e.refLine = e.refLine ?? v.line ?? null;
    e.refLabel = e.refLabel ?? v.label ?? null;
  }
  // Manifest-only items that were not referenced: ensure they exist too (handled by addManifestItem above).
  // Remove manifest-only marker when a ref merged into it.
  for (const e of entries.values()) if (e.refs.length) e.manifestOnly = false;
  const observedAt = now().toISOString();
  const items = [];
  for (const key of order) {
    const e = entries.get(key);
    const base = {
      key: e.key, title: e.title, summary: e.summary, manifestSummary: e.manifestItem ? cleanSummary(e.manifestItem.summary) : null,
      kind: e.kind, label: e.manifestItem ? cleanLabel(e.manifestItem.label, e.title) : (e.label || e.title),
      category: e.category, registeredBy: e.registeredBy, registeredAt: e.registeredAt,
      evidenceIds: [...e.evidenceIds], summaryRefs: e.refs, manifestOnly: e.manifestOnly, manifestNote: e.manifestNote, idIssue: e.idIssue,
      invalidRef: e.invalidRef || null, withdrawn: e.withdrawn || null, risk: "active", fullWarning: true, observedAt, openable: false,
    };
    if (e.kind === "invalid") { items.push({ ...base, state: "blocked", stateReason: e.invalidRef?.reason || "引用无效" }); continue; }
    if (e.kind === "url") {
      items.push({ ...base, url: e.url, displayUrl: e.displayUrl, state: e.withdrawn ? "withdrawn" : "unverified", stateReason: e.withdrawn ? "已撤下" : "外部链接 · 未校验（不自动访问）", openable: !e.withdrawn });
      continue;
    }
    const line = e.manifestItem && Number.isInteger(e.manifestItem.line) ? e.manifestItem.line : (Number.isInteger(e.refLine) ? e.refLine : null);
    const baseline = e.manifestItem && e.manifestItem.baseline && typeof e.manifestItem.baseline === "object" ? {
      bytes: Number.isFinite(e.manifestItem.baseline.bytes) ? e.manifestItem.baseline.bytes : undefined,
      sha256: typeof e.manifestItem.baseline.sha256 === "string" ? e.manifestItem.baseline.sha256.slice(0, 64) : undefined,
    } : null;
    const obs = observeFile({ workspaceDir: ws, taskId, scope: e.scope, relPath: e.path, baseline, signal: key });
    let state = obs.state; let stateReason = obs.reason;
    if (e.withdrawn) { state = "withdrawn"; stateReason = "已撤下" + (e.withdrawn.reason ? "：" + e.withdrawn.reason : ""); }
    let baselineState = obs.baselineState;
    items.push({
      ...base, scope: e.scope, path: e.path, workspacePath: workspacePathFor(taskId, e.scope, e.path), line,
      state, stateReason, bytes: obs.bytes, modifiedAt: obs.modifiedAt, baseline: baseline || null, baselineState,
      openable: state === "present",
    });
  }
  return {
    ok: true,
    taskId,
    manifest: { status: manifestStatus, revision: manifest.revision ?? null, updated: manifest.updated ?? null, errors: manifest.errors || [] },
    summaries: { status: summaries.status, count: summaries.lines.length, errors: summaries.errors || [] },
    items,
    generatedAt: observedAt,
  };
}
