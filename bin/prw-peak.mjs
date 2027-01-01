#!/usr/bin/env node
// prw-peak — local peak/valley status, user choice and auto switch for PRW.
// Pure local file operations (no network, no credentials):
//   node bin/prw-peak.mjs status [--provider p] [--model m] [--json]
//   node bin/prw-peak.mjs choice --root <rootId> --choice continue_once|continue_window|pause [--provider p] [--model m] [--json]
//   node bin/prw-peak.mjs set-auto --root <rootId> --on|--off [--json]
// Config lives at $DSH_HOME/prw/peak-hours.json. Exit codes: 0 ok, 1 unexpected/IO error, 2 invalid args/refused.
import { defaultPrwHome } from "../lib/prw-consent.mjs";
import {
  PEAK_CHOICES, DEFAULT_RULES, readPeakState, evaluatePeak, viewPeakStatus, setPeakAuto, recordPeakChoice, isSafePeakRootId,
} from "../lib/prw-peak-hours.mjs";

const DEFAULT_PROVIDER = "command-code";
const DEFAULT_MODEL = "deepseek/deepseek-v4.1-flash";

function usage() {
  return [
    "用法：",
    "  prw-peak status [--provider <p>] [--model <m>] [--now <ISO>] [--json]",
    "  prw-peak choice --root <rootId> --choice continue_once|continue_window|pause [--provider <p>] [--model <m>] [--now <ISO>] [--json]",
    "  prw-peak set-auto --root <rootId> --on|--off [--now <ISO>] [--json]",
    "环境变量 DSH_HOME 决定配置文件位置（默认 ~/.dsh）；不联网、不读取凭据。",
  ].join("\n");
}

function hasJsonFlag(argv) { return argv.includes("--json"); }
function emitError(message, code, json) {
  if (json) console.error(JSON.stringify({ ok: false, error: message, code: typeof code === "number" ? code : 1 }));
  else console.error(`prw-peak: ${message}`);
  process.exitCode = typeof code === "number" && code >= 0 ? code : 1;
}
function argError(message, json) {
  const e = new Error(message);
  e.cliCode = 2; e.json = json; throw e;
}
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
function parseNow(value, json) {
  if (value === undefined) return new Date();
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) argError(`--now 不是有效时间：${value}`, json);
  return d;
}
function pickRoute(o) {
  const provider = typeof o.provider === "string" && o.provider ? o.provider : DEFAULT_PROVIDER;
  const model = typeof o.model === "string" && o.model ? o.model : DEFAULT_MODEL;
  return { provider, model };
}
function printStatus(lines, view, route, extra = {}) {
  lines.push(`模型：${route.provider} / ${route.model}`);
  lines.push(`当前时间：${view.now}`);
  lines.push(`当前时段：${view.isPeak ? "峰值（自动巡检/自动拉起暂停）" : (view.configStatus === "ok" || view.configStatus === "missing" ? "谷值（正常自动推进）" : "谷值/无规则（正常）")}`);
  lines.push(`当前峰值窗口：${view.peakWindowKey ?? "无"}`);
  lines.push(`下一次峰谷切换：${view.nextTransitionAt ?? "无"}`);
  lines.push(`自动检测 auto：${view.auto ? "开启（峰值自动静默暂停、谷值自动恢复）" : "关闭（默认；峰值需先询问用户）"}（profile 级全局开关）`);
  lines.push(`本窗口 override：${view.override ? `${view.override.choice}（窗口 ${view.override.windowKey}）` : "无"}`);
  lines.push(`配置文件状态：${view.configStatus}${view.configStatus === "corrupt" || view.configStatus === "unreadable" ? "（已回退默认配置，未覆盖损坏文件）" : ""}`);
  if (extra.rootId) lines.push(`rootId：${extra.rootId}`);
  if (extra.choice) lines.push(`已记录选择：${extra.choice}（窗口 ${extra.windowKey}）`);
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
  if (cmd === "status") {
    const o = parseArgs(rest, { valueFlags: ["--provider", "--model", "--now", "--root"], boolFlags: ["--json"] }, json);
    if (o.root !== undefined && !isSafePeakRootId(o.root)) argError("非法 rootId", json);
    const route = pickRoute(o);
    const now = parseNow(o.now, json);
    const prwHome = defaultPrwHome();
    const view = viewPeakStatus({ prwHome, now, provider: route.provider, model: route.model, rootId: o.root ?? null });
    if (json) {
      console.log(JSON.stringify({ ok: true, ...view, rootId: o.root ?? null }, null, 2));
      return;
    }
    const lines = [];
    printStatus(lines, view, route, { rootId: o.root ?? null });
    console.log(lines.join("\n"));
    return;
  }
  if (cmd === "choice") {
    const o = parseArgs(rest, { valueFlags: ["--root", "--choice", "--provider", "--model", "--now"], boolFlags: ["--json"] }, json);
    if (!o.root) argError("choice 需要 --root <rootId>", json);
    if (!isSafePeakRootId(o.root)) argError("非法 rootId（仅允许字母数字开头、长度 1-160 的 [A-Za-z0-9._:-]）", json);
    if (typeof o.choice !== "string" || !PEAK_CHOICES.includes(o.choice)) argError("--choice 必须是 continue_once|continue_window|pause 之一", json);
    const route = pickRoute(o);
    const now = parseNow(o.now, json);
    const prwHome = defaultPrwHome();
    const state = readPeakState(prwHome);
    if (state.status === "corrupt" || state.status === "unreadable") {
      argError("peak-hours.json 损坏或无法读取，已回退默认配置；为避免覆盖损坏文件，拒绝写入。请修复或删除后重试。", json);
      return;
    }
    const ev = evaluatePeak(now, route.provider, route.model, state.config);
    if (!ev.isPeak || !ev.windowKey) {
      argError(`当前时间不在 ${route.provider} / ${route.model} 的峰值时段，无法记录本时段选择（可传 --provider/--model/--now 对应会话实际模型）`, json);
      return;
    }
    recordPeakChoice(prwHome, o.root, o.choice, ev.windowKey, { now: now.getTime() });
    const view = viewPeakStatus({ prwHome, now, provider: route.provider, model: route.model, rootId: o.root });
    if (json) {
      console.log(JSON.stringify({ ok: true, rootId: o.root, choice: o.choice, windowKey: ev.windowKey, ...view }, null, 2));
      return;
    }
    const lines = [`已为 root ${o.root} 记录选择：${o.choice}（峰值窗口 ${ev.windowKey}）`];
    printStatus(lines, view, route, { rootId: o.root, choice: o.choice, windowKey: ev.windowKey });
    console.log(lines.join("\n"));
    return;
  }
  if (cmd === "set-auto") {
    const o = parseArgs(rest, { valueFlags: ["--root", "--now", "--provider", "--model"], boolFlags: ["--on", "--off", "--json"] }, json);
    if (!o.root) argError("set-auto 需要 --root <rootId>", json);
    if (!isSafePeakRootId(o.root)) argError("非法 rootId", json);
    const on = o.on === true; const off = o.off === true;
    if (on === off) argError("set-auto 必须且只能指定 --on 或 --off 之一", json);
    const route = pickRoute(o);
    const now = parseNow(o.now, json);
    const prwHome = defaultPrwHome();
    const state = readPeakState(prwHome);
    if (state.status === "corrupt" || state.status === "unreadable") {
      argError("peak-hours.json 损坏或无法读取，已回退默认配置；为避免覆盖损坏文件，拒绝写入。请修复或删除后重试。", json);
      return;
    }
    setPeakAuto(prwHome, on, { now: now.getTime() });
    const view = viewPeakStatus({ prwHome, now, provider: route.provider, model: route.model, rootId: o.root });
    if (json) {
      console.log(JSON.stringify({ ok: true, rootId: o.root, auto: view.auto, ...view }, null, 2));
      return;
    }
    const lines = [`已设置 auto=${on ? "true（自动检测/自动暂停恢复）" : "false（默认：峰值先询问）"}（profile 级全局开关；--root 仅作标识）`];
    printStatus(lines, view, route, { rootId: o.root });
    console.log(lines.join("\n"));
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
  else emitError(String(e && e.message || e).slice(0, 400), 1, json);
}
