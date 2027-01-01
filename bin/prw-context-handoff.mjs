#!/usr/bin/env node
// prw-context-handoff — local status / settings / dry-run preview for PRW context handoff.
// Local file operations only (no network, no credential values):
//   node bin/prw-context-handoff.mjs status [--root <id>] [--json]
//   node bin/prw-context-handoff.mjs settings --root <id> [--enabled on|off] [--threshold <n>] [--json]
//   node bin/prw-context-handoff.mjs migrate --root <id> (--dry-run | --write) [--workspace <dir>] [--title <text>] [--json]
// Config lives at $DSH_HOME/prw/context-handoff.json. Exit codes: 0 ok, 1 unexpected/IO error, 2 invalid args/refused.
// `migrate --dry-run` is read-only (writes nothing); `migrate --write` writes HANDOFF.md/HANDOFF.json only.
// Real migration (create/rename/wake a live session) is only available through POST /api/prw-progress/handoff.
import fs from "node:fs";
import path from "node:path";
import { defaultPrwHome } from "../lib/prw-consent.mjs";
import { readJsonFileCompat } from "../lib/prw-json-compat.mjs";
import { readBoundTasks, taskLastActivityMs } from "../lib/prw-auto-advance.mjs";
import {
  defaultDshHome, defaultHandoffConfig, readHandoffState, viewHandoffStatus, setHandoffSettings,
  validateThresholdTokens, isSafeHandoffRootId, deriveMigratedTitle, collectWorkspaceTitles,
  generateHandoff, fallbackHandoffDirName, HANDOFF_MIN_TOKENS, HANDOFF_MAX_TOKENS, HANDOFF_DEFAULT_MAX_TITLE_BYTES,
} from "../lib/prw-context-handoff.mjs";

function usage() {
  return [
    "用法：",
    "  prw-context-handoff status [--root <id>] [--json]",
    "  prw-context-handoff settings --root <id> [--enabled on|off] [--threshold <n>] [--json]",
    "  prw-context-handoff migrate --root <id> --dry-run [--workspace <dir>] [--title <text>] [--json]   # 只读预览，不写文件",
    "  prw-context-handoff migrate --root <id> --write   [--workspace <dir>] [--title <text>] [--json]   # 仅生成 HANDOFF.md/HANDOFF.json，不建会话、不改状态",
    "阈值范围 64000–2000000（默认 1000000 tokens），enabled 默认 true。",
    "环境变量 DSH_HOME 决定配置位置（默认 ~/.dsh）。真实搬家（创建/命名/唤醒新会话）请调用 POST /api/prw-progress/handoff {sessionId, action:'migrate-now'}。",
    "不联网、不读取凭据值。退出码：0 成功，1 未预期/IO 错误，2 非法参数或拒绝写入。",
  ].join("\n");
}

function hasJsonFlag(argv) { return argv.includes("--json"); }
function emitError(message, code, json) {
  if (json) console.error(JSON.stringify({ ok: false, error: message, code: typeof code === "number" ? code : 1 }));
  else console.error(`prw-context-handoff: ${message}`);
  process.exitCode = typeof code === "number" && code >= 0 ? code : 1;
}
function argError(message, json) { const e = new Error(message); e.cliCode = 2; e.json = json; throw e; }
function parseArgs(argv, { valueFlags = [], boolFlags = [] } = {}, json = false) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (valueFlags.includes(a)) {
      const v = argv[i + 1];
      if (v === undefined || v === "" || v.startsWith("--")) argError(`缺少 ${a} 的参数值`, json);
      out[a.slice(2)] = v; i++;
    } else if (boolFlags.includes(a)) {
      out[a.slice(2)] = true;
    } else {
      argError(`未知参数：${a}`, json);
    }
  }
  return out;
}
function parseRoot(value, json, required = false) {
  if (value === undefined) { if (required) argError("缺少 --root <id>", json); return null; }
  if (!isSafeHandoffRootId(value)) argError("非法 rootId（仅允许字母数字开头、长度 1-160 的 [A-Za-z0-9._:-]）", json);
  return value;
}

function readProjcacheTitle(prwHome, rootId) {
  try {
    const dshHome = defaultDshHome();
    const file = path.join(dshHome, "storages", "session_projcache", "sessions", `${rootId}.json`);
    const r = readJsonFileCompat(file);
    if (!r.ok || !r.value || typeof r.value !== "object") return { title: "", cwd: null };
    const rec = r.value.record && typeof r.value.record === "object" ? r.value.record : r.value;
    const rows = rec.rows && typeof rec.rows === "object" ? rec.rows : {};
    const title = rows.title && typeof rows.title === "object" && typeof rows.title.val === "string" ? rows.title.val : "";
    const cwd = rec.identity && typeof rec.identity === "object" && typeof rec.identity.cwd === "string" ? rec.identity.cwd : null;
    return { title, cwd };
  } catch { return { title: "", cwd: null }; }
}

function pickTaskDir(workspace, rootId) {
  let bound = null;
  try { bound = readBoundTasks(workspace, rootId).sort((a, b) => taskLastActivityMs(b.dir) - taskLastActivityMs(a.dir))[0] || null; } catch { bound = null; }
  return bound ? { taskDir: bound.dir, bound: true } : { taskDir: path.join(workspace, ".dsh", "tasks", fallbackHandoffDirName(rootId)), bound: false };
}

function printStatus(lines, view, rootId) {
  lines.push(`配置状态：${view.configStatus}${view.configStatus === "corrupt" || view.configStatus === "unreadable" ? "（已回退默认配置，未覆盖损坏文件）" : ""}`);
  lines.push(`自动搬家 enabled：${view.enabled ? "true（达阈值自动搬家）" : "false（关闭；仅提示/手动）"}`);
  lines.push(`阈值 thresholdTokens：${view.thresholdTokens}（允许 ${view.minTokens}–${view.maxTokens}，默认 1000000）`);
  lines.push(`配置更新时间：${view.config.updatedAt ?? "无"}`);
  if (rootId) {
    lines.push(`rootId：${rootId}`);
    lines.push(`本 root 是否已迁移：${view.migrated ? `是（新会话 ${view.migrated.newSessionId}，标题《${view.migrated.title}》，时间 ${view.migrated.at}）` : "否"}`);
    lines.push(`本 root 失败记录：${view.failure ? `${view.failure.code}（第 ${view.failure.count} 次${view.failure.halted ? "，已自动停手" : ""}）` : "无"}`);
  }
  lines.push(`最近一次搬家：${view.latestHandoff ? `旧 ${view.latestHandoff.oldSessionId} → 新 ${view.latestHandoff.newSessionId}《${view.latestHandoff.title}》（${view.latestHandoff.at}）` : "无"}`);
}

function main() {
  const argv = process.argv.slice(2);
  const cmd = argv[0];
  const rest = argv.slice(1);
  const json = hasJsonFlag(rest);
  if (!cmd || cmd === "--help" || cmd === "-h" || cmd === "help") {
    console.error(usage());
    process.exitCode = 2;
    return;
  }
  const prwHome = defaultPrwHome();

  if (cmd === "status") {
    const o = parseArgs(rest, { valueFlags: ["--root"], boolFlags: ["--json"] }, json);
    const rootId = parseRoot(o.root, json, false);
    const view = viewHandoffStatus({ prwHome, rootId, now: Date.now() });
    if (json) {
      console.log(JSON.stringify({ ok: true, ...view, lastHandoff: view.latestHandoff, migratedRoots: rootId ? undefined : readHandoffState(prwHome).config.migratedRoots }, null, 2));
      return;
    }
    const lines = [];
    printStatus(lines, view, rootId);
    console.log(lines.join("\n"));
    return;
  }

  if (cmd === "settings") {
    const o = parseArgs(rest, { valueFlags: ["--root", "--enabled", "--threshold"], boolFlags: ["--json"] }, json);
    const rootId = parseRoot(o.root, json, true);
    if (o.enabled === undefined && o.threshold === undefined) argError("settings 需要 --enabled on|off 或 --threshold <n> 至少之一", json);
    if (o.enabled !== undefined && o.enabled !== "on" && o.enabled !== "off") argError("--enabled 只能是 on 或 off", json);
    let threshold;
    if (o.threshold !== undefined) {
      if (!/^\d+$/.test(o.threshold)) argError("--threshold 必须是整数（64000–2000000）", json);
      threshold = Number(o.threshold);
      if (!validateThresholdTokens(threshold)) argError(`--threshold 超出允许范围（${HANDOFF_MIN_TOKENS}–${HANDOFF_MAX_TOKENS}）`, json);
    }
    const state = readHandoffState(prwHome);
    if (state.status === "corrupt" || state.status === "unreadable") argError("context-handoff.json 损坏或无法读取，已回退默认配置；为避免覆盖损坏文件，拒绝写入。请修复或删除后重试。", json);
    const patch = {};
    if (o.enabled !== undefined) patch.enabled = o.enabled === "on";
    if (threshold !== undefined) patch.thresholdTokens = threshold;
    setHandoffSettings(prwHome, patch, { now: Date.now(), rootId });
    const view = viewHandoffStatus({ prwHome, rootId, now: Date.now() });
    if (json) {
      console.log(JSON.stringify({ ok: true, rootId, ...view }, null, 2));
      return;
    }
    const lines = [`已更新上下文搬家设置（profile 级；--root 仅作身份与清除该 root 失败记录）`];
    printStatus(lines, view, rootId);
    console.log(lines.join("\n"));
    return;
  }

  if (cmd === "migrate") {
    const o = parseArgs(rest, { valueFlags: ["--root", "--workspace", "--title"], boolFlags: ["--dry-run", "--write", "--json"] }, json);
    const rootId = parseRoot(o.root, json, true);
    if (o["dry-run"] && o.write) argError("--dry-run 与 --write 只能指定其一", json);
    if (!o["dry-run"] && !o.write) argError("migrate 需要 --dry-run（只读预览）或 --write（仅生成 HANDOFF 文件）；真实搬家请调用 POST /api/prw-progress/handoff {sessionId:'" + rootId + "', action:'migrate-now'}", json);
    const cache = readProjcacheTitle(prwHome, rootId);
    const workspace = o.workspace || cache.cwd || "";
    if (!workspace) argError("无法确定工作区：请传 --workspace <dir>（或该 root 在 projcache 中有 cwd）", json);
    if (!path.isAbsolute(workspace)) argError("--workspace 必须是绝对路径", json);
    const oldTitle = o.title !== undefined ? o.title : cache.title;
    const { taskDir, bound } = pickTaskDir(workspace, rootId);
    const existing = collectWorkspaceTitles({ workspace, prwHome, projcacheDir: path.join(defaultDshHome(), "storages", "session_projcache", "sessions") });
    const titleRes = deriveMigratedTitle(oldTitle, new Date(), existing, { maxTitleBytes: HANDOFF_DEFAULT_MAX_TITLE_BYTES });
    if (!titleRes.ok) argError(`命名失败（${titleRes.code}）：${titleRes.message || ""}`, json);
    const gen = generateHandoff({
      taskDir, workspaceDir: workspace, rootId, oldTitle: oldTitle || null, newTitle: titleRes.title, now: new Date(),
      write: o.write === true, boundTask: bound,
    });
    if (o["dry-run"]) {
      if (json) {
        console.log(JSON.stringify({ ok: true, dryRun: true, wrote: false, rootId, oldTitle: oldTitle || null, newTitle: titleRes.title, taskDir, boundTask: bound, handoffFile: gen.handoffFile, handoffJson: gen.handoffJson, markdown: gen.markdown, manifest: gen.manifest }, null, 2));
      } else {
        console.log(`[dry-run] 只读预览（未写入任何文件）`);
        console.log(`rootId：${rootId}；旧标题：${oldTitle || "（无）"}；预览新标题：${titleRes.title}`);
        console.log(`目标任务目录：${taskDir}（${bound ? "绑定任务" : "无绑定任务：将新建 handoff 目录"}）`);
        console.log(`将写入：${gen.handoffFile} 与 ${gen.handoffJson}`);
        console.log("----- HANDOFF.md 预览 -----");
        console.log(gen.markdown);
      }
      return;
    }
    const summary = { ok: true, dryRun: false, wrote: true, rootId, oldTitle: oldTitle || null, newTitle: titleRes.title, taskDir, boundTask: bound, handoffFile: gen.handoffFile, handoffJson: gen.handoffJson, filesCount: gen.files.length, evidenceCount: gen.evidence.length, backups: gen.backups };
    if (json) { console.log(JSON.stringify(summary, null, 2)); return; }
    console.log(`已生成搬家文档（仅本地文件；未创建会话、未修改 context-handoff.json）：`);
    console.log(`rootId：${rootId}；新会话预览标题：${titleRes.title}`);
    console.log(`HANDOFF.md：${gen.handoffFile}`);
    console.log(`HANDOFF.json：${gen.handoffJson}`);
    console.log(`文件总线 ${gen.files.length} 项；证据 ${gen.evidence.length} 项；备份 ${gen.backups.length} 个`);
    return;
  }

  argError(`未知子命令：${cmd}\n${usage()}`, json);
}

try {
  main();
} catch (e) {
  const json = hasJsonFlag(process.argv.slice(2));
  if (e && e.cliCode === 2) emitError(e.message, 2, json);
  else if (e && e.expose === true) emitError(String(e.message || e), 2, json);
  else emitError(String((e && e.message) || e).slice(0, 400), 1, json);
}
