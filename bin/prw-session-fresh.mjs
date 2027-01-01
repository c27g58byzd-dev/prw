#!/usr/bin/env node
// PRW session-freshness CLI (stdlib only).
//  Usage: node bin/prw-session-fresh.mjs [<sessionId>] [--json]
//    - sessionId 缺省时读取环境变量 DSH_SESSION_ID（当前会话 id）。
//    - 只读；不输出消息原文/凭据。
//  Exit codes:
//    0 = fresh（真实用户发言 ≤9，不建议新开会话，当前会话继续）
//    1 = not-fresh（真实用户发言 ≥10，才可按旧规则建议新开会话）
//    2 = usage error（缺参数/非法参数/--help）
//    3 = unknown（无数据/日志与缓存不可读，保守：不循环建议新开）
//    4 = invalid sessionId（非法或含路径穿越字符）
//
//  Output (--json):
//    { "sessionId": "...", "freshness": "fresh|not-fresh|unknown", "turns": <number|null>,
//      "source": "session-log|sessionStats|turnBoundary|no-data|log-unreadable|invalid-session-id|...",
//      "advice": "do-not-suggest-new-session|may-suggest-new-session|do-not-loop-suggest-new-session",
//      "exitCode": 0|1|3|4 }
import {
  readSessionTurns,
  isValidSessionId,
  parseFreshness,
  adviceForFreshness,
  exitCodeForFreshness,
  EXIT_USAGE,
  EXIT_UNKNOWN,
  EXIT_INVALID_SESSION,
  FRESH_MAX_TURNS,
} from "../lib/prw-session-fresh.mjs";

const usage = `PRW session-freshness detection (read-only)

  node bin/prw-session-fresh.mjs [<sessionId>] [--json]

  sessionId：当前会话 header.id 或环境变量 DSH_SESSION_ID；省略时自动读取 DSH_SESSION_ID。

  检查当前 PRW 根会话的真实用户发言轮数（排除 PRW 自动注入、系统提醒、调度/子代理通知等）：
    ≤${FRESH_MAX_TURNS}  → fresh      （不建议新开会话，当前会话继续；退出码 0）
    ≥${FRESH_MAX_TURNS + 1} → not-fresh  （才可按旧规则建议新开会话；退出码 1）
    无数据/不可读 → unknown（保守：不循环建议新开，仍以当前会话推进；退出码 3）

  环境变量：DSH_HOME（已是 .dsh 目录本身；未设置时用 USERPROFILE/.dsh 或 HOME/.dsh）。
  Exit: 0 fresh | 1 not-fresh | 2 usage | 3 unknown/error | 4 invalid sessionId
`;

function usageError(json, message) {
  if (json) {
    console.log(JSON.stringify({ error: "usage", message, exitCode: EXIT_USAGE }));
  } else {
    console.error(`错误：${message}\n\n${usage}`);
  }
  return EXIT_USAGE;
}

async function main() {
  const argv = process.argv.slice(2);
  let json = false;
  let help = false;
  let sessionId = null;
  const unexpected = [];

  for (const arg of argv) {
    if (arg === "--json") json = true;
    else if (arg === "--help" || arg === "-h") help = true;
    else if (arg.startsWith("-")) unexpected.push(arg);
    else if (sessionId === null) sessionId = arg;
    else unexpected.push(arg);
  }

  if (help) {
    process.stdout.write(usage);
    return EXIT_USAGE;
  }
  if (unexpected.length > 0) {
    return usageError(json, `无法识别的参数：${unexpected.join(" ")}`);
  }
  if (!sessionId) {
    const envId = typeof process.env.DSH_SESSION_ID === "string" ? process.env.DSH_SESSION_ID.trim() : "";
    if (envId) sessionId = envId;
  }
  if (!sessionId) {
    return usageError(json, "缺少 sessionId（可传参，或设置环境变量 DSH_SESSION_ID）");
  }

  if (!isValidSessionId(sessionId)) {
    if (json) {
      console.log(JSON.stringify({
        sessionId,
        freshness: "unknown",
        turns: null,
        source: "invalid-session-id",
        advice: "do-not-loop-suggest-new-session",
        exitCode: EXIT_INVALID_SESSION,
        error: "sessionId 非法（仅允许字母数字下划线连字符，不含路径分隔符或 ..）",
      }));
    } else {
      console.error("错误：非法 sessionId（仅允许字母数字下划线连字符，且不含路径分隔符或 ..）");
    }
    return EXIT_INVALID_SESSION;
  }

  try {
    const result = await readSessionTurns({ sessionId });
    const freshness = parseFreshness(result.turns);
    const advice = adviceForFreshness(freshness);
    const exitCode = exitCodeForFreshness(freshness);
    const out = {
      sessionId,
      freshness,
      turns: typeof result.turns === "number" ? result.turns : null,
      source: result.source,
      advice,
      exitCode,
    };
    if (result.format) out.format = result.format;
    if (typeof result.totalEvents === "number") out.totalEvents = result.totalEvents;
    if (typeof result.userMessageEvents === "number") out.userMessageEvents = result.userMessageEvents;
    if (typeof result.fallback === "string") out.fallback = result.fallback;
    if (typeof result.detail === "string") out.detail = result.detail;

    if (json) {
      console.log(JSON.stringify(out, null, 2));
    } else {
      const label = freshness === "fresh" ? `fresh (≤${FRESH_MAX_TURNS})` : freshness === "not-fresh" ? `not-fresh (≥${FRESH_MAX_TURNS + 1})` : "unknown";
      console.log(`session=${sessionId} turns=${out.turns ?? "?"} freshness=${label} source=${out.source}`);
      console.log(`advice=${advice}`);
    }
    return exitCode;
  } catch (err) {
    if (json) {
      console.log(JSON.stringify({
        sessionId,
        freshness: "unknown",
        turns: null,
        source: "error",
        advice: "do-not-loop-suggest-new-session",
        exitCode: EXIT_UNKNOWN,
        error: String(err && err.message ? err.message : err),
      }));
    } else {
      console.error(`session-fresh error: ${err && err.message ? err.message : err}`);
    }
    return EXIT_UNKNOWN;
  }
}

main().then(
  (code) => { process.exitCode = code; },
  (err) => {
    console.error(`session-fresh fatal: ${err && err.message ? err.message : err}`);
    process.exitCode = EXIT_UNKNOWN;
  },
);
