// PRW session-freshness detection (stdlib only; zstd needs Node's node:zlib zstd API, e.g. Node >=22.15).
//
// 判定当前 PRW 根会话是否“新会话/个位数对话”，用于 intake 门避免“新开一页还被建议再新开一页”的死循环：
//   - 真实用户发言 ≤9 轮 → fresh（不建议新开，当前会话继续；退出码 0）
//   - 真实用户发言 ≥10 轮 → not-fresh（才可按旧规则建议新开；退出码 1）
//   - 无数据/不可读 → unknown（保守：不循环建议新开，仍以当前会话推进；退出码 3）
//
// 数据来源优先级：
//   1) DSH session 日志 $DSH_HOME/sessions/<workspace>/<sessionId>/session.v4.jsonl.zstd
//      （兼容无 "session-" 前缀目录、旧扁平布局 <dir>/<sessionId>.v4.jsonl(.zstd)、直接 .jsonl）
//      用 node:zlib 的 createZstdDecompress / zstdDecompressSync 读 zstd，不用 gunzip。
//      统计 type==="user/message" 的真实用户发言（排除 prw-auto-resume / prw-watchdog / prw-intake-gate /
//      system-reminder / agent 注入 / schedule / goal 等来源）。
//   2) 回退 $DSH_HOME/storages/session_projcache/sessions/<sessionId>.json
//      record.rows.sessionStats.val.turns；缺失时尝试 record.rows.turnBoundary.val.lastTurn。
//      （projcache 的 turns 含自动/调度 turn，口径较宽，仅在日志不可用时使用。）
//   3) 无数据/不可读 → unknown。
//
// 只读，不修改任何 DSH 文件；不输出/不记录消息原文或凭据。

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import zlib from "node:zlib";

export const FRESH_MAX_TURNS = 9;

export const EXIT_FRESH = 0;
export const EXIT_NOT_FRESH = 1;
export const EXIT_USAGE = 2;
export const EXIT_UNKNOWN = 3;
export const EXIT_INVALID_SESSION = 4;

// 会话日志读取上限（防 OOM / 解压炸弹；超过上限按“不可读”回退 projcache 或 unknown）。
const MAX_COMPRESSED_LOG_BYTES = 128 * 1024 * 1024;
const MAX_UNCOMPRESSED_LOG_BYTES = 512 * 1024 * 1024;

// ---------- sessionId 校验与路径穿越防护 ----------

// 常规会话 id：session-<uuid>、纯 uuid、或字母数字下划线连字符；不含路径分隔符 / "." / ".."。
const SESSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

export function isValidSessionId(sessionId) {
  return (
    typeof sessionId === "string" &&
    SESSION_ID_RE.test(sessionId) &&
    !sessionId.includes("..")
  );
}

// 解析 DSH_HOME：DSH_HOME 已是 .dsh 目录本身（本机实测 C:\Users\Administrator\.dsh），直接返回；
// 未设置时才在 USERPROFILE（或 HOME / os.homedir()）下拼 ".dsh"。切不可拼成 ~/.dsh/.dsh。
export function resolveDshHome(env = process.env || {}) {
  const explicit = typeof env.DSH_HOME === "string" ? env.DSH_HOME.trim() : "";
  if (explicit) return explicit;
  const base =
    (typeof env.USERPROFILE === "string" && env.USERPROFILE.trim()) ||
    (typeof env.HOME === "string" && env.HOME.trim()) ||
    os.homedir();
  return path.join(base, ".dsh");
}

export function defaultSessionsDir(dshHome) {
  return path.join(dshHome, "sessions");
}

export function defaultProjCachePath(dshHome, sessionId) {
  return path.join(dshHome, "storages", "session_projcache", "sessions", `${sessionId}.json`);
}

function sessionIdVariants(sessionId) {
  const names = [sessionId];
  if (sessionId.startsWith("session-")) {
    const bare = sessionId.slice("session-".length);
    if (bare) names.push(bare);
  }
  return names;
}

function projCacheCandidates(dshHome, sessionId, explicitPath) {
  if (explicitPath) return [explicitPath];
  const out = [];
  for (const name of sessionIdVariants(sessionId)) {
    const p = defaultProjCachePath(dshHome, name);
    if (!out.includes(p)) out.push(p);
  }
  return out;
}

function addExistingFile(out, file) {
  try {
    if (fs.statSync(file).isFile() && !out.includes(file)) out.push(file);
  } catch { /* missing */ }
}

// 找到与 sessionId 匹配的会话日志候选文件（zstd 优先于同在目录下的 .jsonl）。
// 真实 DSH 布局：<sessionsDir>/<workspace-key>/<sessionId>/session.v4.jsonl.zstd
function candidateLogFiles(sessionsDir, sessionId) {
  const out = [];
  const names = sessionIdVariants(sessionId);
  const addSessionDir = (dir) => {
    for (const f of ["session.v4.jsonl.zstd", "session.v4.jsonl"]) {
      addExistingFile(out, path.join(dir, f));
    }
  };
  const addWorkspaceLikeDir = (dir) => {
    for (const n of names) addSessionDir(path.join(dir, n));
    // 旧实现假设的扁平布局：<dir>/<sessionId>.v4.jsonl(.zstd)
    for (const n of names) {
      addExistingFile(out, path.join(dir, `${n}.v4.jsonl.zstd`));
      addExistingFile(out, path.join(dir, `${n}.v4.jsonl`));
    }
  };

  // sessionsDir 本身可能就是一个会话目录（便于测试/直接传目录）。
  if (names.includes(path.basename(sessionsDir))) addSessionDir(sessionsDir);

  addWorkspaceLikeDir(sessionsDir);

  let entries = [];
  try {
    entries = fs.readdirSync(sessionsDir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const ent of entries) {
    if (ent && ent.isDirectory && ent.isDirectory()) {
      addWorkspaceLikeDir(path.join(sessionsDir, ent.name));
    }
  }
  return out;
}

// ---------- 来源判定：只数真实用户发言 ----------

// 真实 DSH 事件形如 {type:"user/message", data:{role, source:{kind}, content:[...]}}；
// data.source.kind 为 "user" 才是真人输入；自动/系统注入使用其它 kind（prw-auto-resume、prw-watchdog、
// prw-intake-gate、agent-message、agent-instructions、runtime-context、skill-catalog、time-context、
// schedule、goal、subagent-settled、user-approval 等），一律不计。
const HUMAN_SOURCE_KINDS = new Set(["user", "human"]);

function sourceKindOf(event) {
  const data = event && event.data && typeof event.data === "object" ? event.data : {};
  const src = data.source;
  if (src && typeof src === "object" && typeof src.kind === "string" && src.kind.trim()) {
    return src.kind.trim().toLowerCase();
  }
  if (typeof data.sourceKind === "string" && data.sourceKind.trim()) {
    return data.sourceKind.trim().toLowerCase();
  }
  const evSrc = event && event.source;
  if (evSrc && typeof evSrc === "object" && typeof evSrc.kind === "string" && evSrc.kind.trim()) {
    return evSrc.kind.trim().toLowerCase();
  }
  if (event && typeof event.sourceKind === "string" && event.sourceKind.trim()) {
    return event.sourceKind.trim().toLowerCase();
  }
  return null;
}

function analyzeContent(content) {
  let text = "";
  let hasNonTextBlock = false;
  if (typeof content === "string") {
    text = content;
  } else if (Array.isArray(content)) {
    for (const block of content) {
      if (typeof block === "string") {
        text += `\n${block}`;
      } else if (block && typeof block === "object") {
        if (typeof block.text === "string") text += `\n${block.text}`;
        else if (block.type) hasNonTextBlock = true;
      }
    }
  } else if (content && typeof content === "object") {
    if (typeof content.text === "string") text = content.text;
    else if (content.type) hasNonTextBlock = true;
  }
  return { text, hasNonTextBlock };
}

function isSystemReminderText(text) {
  return /^<system-reminder\b/i.test(text.trimStart());
}

// 兼容旧日志/无 source 字段的兜底：排除明显不是真人发言的内容。
function looksLikeInjectedText(trimmedText) {
  if (!trimmedText) return true;
  if (/^<system-reminder\b/i.test(trimmedText)) return true;
  if (/^Agent .+ sent a message:/i.test(trimmedText)) return true;
  if (/^\[PRW\b/.test(trimmedText)) return true;
  return false;
}

export function isHumanUserMessage(event) {
  if (!event || typeof event !== "object") return false;
  if (event.type !== "user/message") return false;
  const data = event.data && typeof event.data === "object" ? event.data : {};
  if (data.role !== undefined && data.role !== null && data.role !== "user") return false;

  const { text, hasNonTextBlock } = analyzeContent(data.content);
  if (isSystemReminderText(text)) return false;

  const kind = sourceKindOf(event);
  if (kind !== null) {
    // 只有明确标记为真人输入来源的才计入（未知/自动/注入 kind 一律不计）。
    return HUMAN_SOURCE_KINDS.has(kind);
  }

  // 来源 kind 缺失（旧日志格式）：按内容保守判断。
  const trimmed = text.trim();
  if (!trimmed && !hasNonTextBlock) return false;
  if (looksLikeInjectedText(trimmed)) return false;
  return true;
}

function newLogState() {
  return { events: 0, humanTurns: 0, userMessageEvents: 0, malformedLines: 0, maxSeq: -1 };
}

function parseLineIntoState(line, state) {
  const s = typeof line === "string" ? line.trim() : "";
  if (!s) return;
  let event;
  try {
    event = JSON.parse(s);
  } catch {
    state.malformedLines += 1;
    return;
  }
  if (!event || typeof event !== "object" || Array.isArray(event)) {
    state.malformedLines += 1;
    return;
  }
  state.events += 1;
  if (event.type !== "user/message") return;
  state.userMessageEvents += 1;
  if (!isHumanUserMessage(event)) return;
  state.humanTurns += 1;
  if (typeof event.seq === "number" && event.seq > state.maxSeq) state.maxSeq = event.seq;
}

function shortError(err, fallback) {
  const code = err && typeof err.code === "string" ? err.code : "";
  return code ? `${fallback}:${code}` : fallback;
}

// 异步流式扫描单个日志文件（zstd 用 createZstdDecompress；.jsonl 直接读）。
async function scanLogFile(filePath) {
  const format = filePath.endsWith(".zstd") ? "zstd" : "jsonl";
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return { ok: false, format, error: "stat-failed", ...newLogState() };
  }
  if (!stat.isFile()) return { ok: false, format, error: "not-a-file", ...newLogState() };
  if (stat.size === 0) return { ok: false, format, error: "empty-file", ...newLogState() };
  if (format === "jsonl" && stat.size > MAX_UNCOMPRESSED_LOG_BYTES) {
    return { ok: false, format, error: "log-too-large", ...newLogState() };
  }
  if (format === "zstd") {
    if (stat.size > MAX_COMPRESSED_LOG_BYTES) {
      return { ok: false, format, error: "compressed-too-large", ...newLogState() };
    }
    if (typeof zlib.createZstdDecompress !== "function") {
      return { ok: false, format, error: "zstd-unavailable", ...newLogState() };
    }
  }

  const state = newLogState();
  let src = null;
  let dec = null;
  try {
    src = fs.createReadStream(filePath);
    let input;
    if (format === "zstd") {
      dec = zlib.createZstdDecompress();
      // pipe 不转发错误，手动把源错误传给解压流，确保 for-await 能拒绝而不是挂起。
      src.on("error", (err) => { try { dec.destroy(err); } catch { /* ignore */ } });
      input = src.pipe(dec);
    } else {
      input = src;
    }

    const decoder = new TextDecoder("utf-8");
    let pending = "";
    let bytes = 0;
    let tooLarge = false;

    for await (const chunk of input) {
      if (typeof chunk === "string") {
        bytes += Buffer.byteLength(chunk, "utf8");
        pending += chunk;
      } else {
        bytes += chunk.length;
        pending += decoder.decode(chunk, { stream: true });
      }
      if (bytes > MAX_UNCOMPRESSED_LOG_BYTES) {
        tooLarge = true;
        break;
      }
      let idx;
      while ((idx = pending.indexOf("\n")) !== -1) {
        let line = pending.slice(0, idx);
        pending = pending.slice(idx + 1);
        if (line.endsWith("\r")) line = line.slice(0, -1);
        parseLineIntoState(line, state);
      }
    }
    if (tooLarge) return { ok: false, format, error: "log-too-large", ...state };
    pending += decoder.decode();
    if (pending.trim()) parseLineIntoState(pending, state);

    if (state.events === 0) {
      return {
        ok: false,
        format,
        error: state.malformedLines > 0 ? "corrupt-log" : "empty-log",
        ...state,
      };
    }
    return { ok: true, format, ...state };
  } catch (err) {
    return {
      ok: false,
      format,
      error: shortError(err, format === "zstd" ? "zstd-decompress-failed" : "read-failed"),
      ...state,
    };
  } finally {
    try { src?.destroy(); } catch { /* ignore */ }
    try { dec?.destroy(); } catch { /* ignore */ }
  }
}

// 同步版（供简单调用/测试；zstd 用 zstdDecompressSync，受同样的上限保护）。
function scanLogFileSync(filePath) {
  const format = filePath.endsWith(".zstd") ? "zstd" : "jsonl";
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return { ok: false, format, error: "stat-failed", ...newLogState() };
  }
  if (!stat.isFile()) return { ok: false, format, error: "not-a-file", ...newLogState() };
  if (stat.size === 0) return { ok: false, format, error: "empty-file", ...newLogState() };
  if (format === "zstd") {
    if (stat.size > MAX_COMPRESSED_LOG_BYTES) {
      return { ok: false, format, error: "compressed-too-large", ...newLogState() };
    }
    if (typeof zlib.zstdDecompressSync !== "function") {
      return { ok: false, format, error: "zstd-unavailable", ...newLogState() };
    }
  } else if (stat.size > MAX_UNCOMPRESSED_LOG_BYTES) {
    return { ok: false, format, error: "log-too-large", ...newLogState() };
  }

  const state = newLogState();
  let buf;
  try {
    buf = fs.readFileSync(filePath);
    if (format === "zstd") buf = zlib.zstdDecompressSync(buf);
  } catch (err) {
    return {
      ok: false,
      format,
      error: shortError(err, format === "zstd" ? "zstd-decompress-failed" : "read-failed"),
      ...state,
    };
  }
  if (buf.length > MAX_UNCOMPRESSED_LOG_BYTES) {
    return { ok: false, format, error: "log-too-large", ...state };
  }
  const text = buf.toString("utf8");
  let start = 0;
  for (let i = 0; i <= text.length; i += 1) {
    if (i === text.length || text.charCodeAt(i) === 10) {
      let line = text.slice(start, i);
      if (line.endsWith("\r")) line = line.slice(0, -1);
      parseLineIntoState(line, state);
      start = i + 1;
    }
  }
  if (state.events === 0) {
    return {
      ok: false,
      format,
      error: state.malformedLines > 0 ? "corrupt-log" : "empty-log",
      ...state,
    };
  }
  return { ok: true, format, ...state };
}

// ---------- projcache 回退 ----------

export function readTurnsFromProjCache(projCachePath) {
  let raw;
  try {
    raw = fs.readFileSync(projCachePath, "utf8");
  } catch {
    return { turns: null, source: "missing" };
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { turns: null, source: "corrupt" };
  }
  try {
    const rows = parsed && parsed.record && parsed.record.rows;
    const stats = rows && rows.sessionStats && rows.sessionStats.val && rows.sessionStats.val.turns;
    if (typeof stats === "number" && Number.isFinite(stats) && stats >= 0) {
      return { turns: stats, source: "sessionStats" };
    }
    const boundary = rows && rows.turnBoundary && rows.turnBoundary.val && rows.turnBoundary.val.lastTurn;
    if (typeof boundary === "number" && Number.isFinite(boundary) && boundary >= 0) {
      return { turns: boundary, source: "turnBoundary" };
    }
  } catch {
    return { turns: null, source: "malformed" };
  }
  return { turns: null, source: "no-turns-field" };
}

// ---------- 对外 API ----------

function logFieldsOf(log) {
  return {
    format: log.format,
    totalEvents: log.events,
    userMessageEvents: log.userMessageEvents,
    malformedLines: log.malformedLines,
    maxSeq: log.maxSeq,
  };
}

function unknownResult(filesFound, logError, cacheSource) {
  return {
    turns: null,
    source: filesFound ? "log-unreadable" : "no-data",
    detail: logError || cacheSource || "no-data",
  };
}

export async function readSessionTurns({ sessionId, dshHome, sessionsDir, projCachePath } = {}) {
  if (!isValidSessionId(sessionId)) {
    return { turns: null, source: "invalid-session-id", fresh: null };
  }
  const home = dshHome || resolveDshHome();
  const sdir = sessionsDir || defaultSessionsDir(home);
  const files = candidateLogFiles(sdir, sessionId);

  let log = { ok: false, error: files.length > 0 ? null : "log-missing" };
  for (const file of files) {
    const r = await scanLogFile(file);
    if (r.ok) {
      log = r;
      break;
    }
    if (!log.error) log.error = r.error;
  }
  if (log.ok) {
    return {
      turns: log.humanTurns,
      source: "session-log",
      count: log.humanTurns,
      ...logFieldsOf(log),
    };
  }

  // 回退 projcache
  let cache = { turns: null, source: "missing" };
  for (const p of projCacheCandidates(home, sessionId, projCachePath)) {
    const r = readTurnsFromProjCache(p);
    cache = r;
    if (typeof r.turns === "number") break;
  }
  if (typeof cache.turns === "number") {
    return {
      turns: cache.turns,
      source: cache.source,
      fallback: files.length > 0 ? "projcache-after-unreadable-log" : "projcache-after-missing-log",
      logError: log.error || undefined,
    };
  }
  return unknownResult(files.length > 0, log.error, cache.source);
}

// fresh = ≤9；not-fresh = ≥10；未知/非法输入 = unknown（保守）。
export function parseFreshness(turns) {
  if (typeof turns !== "number" || !Number.isFinite(turns) || turns < 0) return "unknown";
  return turns <= FRESH_MAX_TURNS ? "fresh" : "not-fresh";
}

export function adviceForFreshness(freshness) {
  if (freshness === "fresh") return "do-not-suggest-new-session";
  if (freshness === "not-fresh") return "may-suggest-new-session";
  return "do-not-loop-suggest-new-session";
}

export function exitCodeForFreshness(freshness) {
  if (freshness === "fresh") return EXIT_FRESH;
  if (freshness === "not-fresh") return EXIT_NOT_FRESH;
  return EXIT_UNKNOWN;
}

export async function isFreshSession(opts = {}) {
  const result = await readSessionTurns(opts);
  return { ...result, freshness: parseFreshness(result.turns) };
}

// 同步便捷版（与异步版同口径/同数据源优先级；CLI 使用异步流式版）。
export function readSessionTurnsSync({ sessionId, dshHome, sessionsDir, projCachePath } = {}) {
  if (!isValidSessionId(sessionId)) {
    return { turns: null, source: "invalid-session-id", fresh: null };
  }
  const home = dshHome || resolveDshHome();
  const sdir = sessionsDir || defaultSessionsDir(home);
  const files = candidateLogFiles(sdir, sessionId);

  let log = { ok: false, error: files.length > 0 ? null : "log-missing" };
  for (const file of files) {
    const r = scanLogFileSync(file);
    if (r.ok) {
      log = r;
      break;
    }
    if (!log.error) log.error = r.error;
  }
  if (log.ok) {
    return {
      turns: log.humanTurns,
      source: "session-log",
      count: log.humanTurns,
      ...logFieldsOf(log),
    };
  }

  let cache = { turns: null, source: "missing" };
  for (const p of projCacheCandidates(home, sessionId, projCachePath)) {
    const r = readTurnsFromProjCache(p);
    cache = r;
    if (typeof r.turns === "number") break;
  }
  if (typeof cache.turns === "number") {
    return {
      turns: cache.turns,
      source: cache.source,
      fallback: files.length > 0 ? "projcache-after-unreadable-log" : "projcache-after-missing-log",
      logError: log.error || undefined,
    };
  }
  return unknownResult(files.length > 0, log.error, cache.source);
}
