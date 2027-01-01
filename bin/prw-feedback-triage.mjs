#!/usr/bin/env node
// prw-feedback-triage — read-only unified report of automatic feedback (GitHub issues + local state).
//   node bin/prw-feedback-triage.mjs [--repo <owner/name>] [--local-state <path>] [--since-days 7]
//        [--now <ISO>] [--out <file>] [--json] [--no-github] [--help]
// Read-only: GET only, no comments/closes/labels, no upload retries, no writes except the optional --out report.
// Exit codes: 0 report generated (even when GitHub fails or local state is missing), 2 invalid args, 1 write/runtime failure.
import fs from "node:fs";
import { GITHUB_REPO } from "../lib/prw-auto-feedback.mjs";
import { defaultTokenProvider } from "../lib/prw-feedback-upload.mjs";
import {
  buildTriageReport, renderTriageMarkdown, scrubTriageText, defaultLocalStateFile,
  DEFAULT_SINCE_DAYS, MAX_PAGES, PER_PAGE,
} from "../lib/prw-feedback-triage.mjs";

const USAGE = [
  "用法：",
  "  node bin/prw-feedback-triage.mjs [选项]",
  "",
  "选项：",
  `  --repo <owner/name>      GitHub 仓库（默认 ${GITHUB_REPO}；旧仓 scrwzk2bzc-a11y/prw 已弃用，不查询、不回退）`,
  "  --local-state <path>     本地 auto-feedback state 文件（默认 $DSH_HOME/prw/auto-feedback.json；缺失仅标注，不报错）",
  "  --since-days <n>         统计窗口天数（默认 7；窗口内 created 标 new、updated 标 updated）",
  "  --now <ISO>              注入当前时间（用于窗口与报告时间，测试/复现用）",
  "  --out <file>             仅把报告写到此文件（不创建目录、不写其他文件、不改本地 state）",
  "  --json                   输出结构化 JSON（默认输出中文 Markdown 报告）",
  "  --no-github              跳过 GitHub 段（不读取 token、不联网），仍生成本地段",
  "  --help, -h               显示本帮助",
  "",
  "行为与边界：",
  "  - 只读：仅发 GET 请求；不评论、不关闭、不打标签、不编辑 issue；不自动重试上传；不修改本地 state。",
  "  - GitHub 查询：label=auto-feedback，state=all，sort=updated desc；分页最多 " + MAX_PAGES + " 页 × " + PER_PAGE + " 条；失败不重试。",
  "  - token：复用 defaultTokenProvider（env PRW_FEEDBACK_TOKEN_FILE → 桌面 token → gh auth），仅内存使用，输出/错误脱敏。",
  "  - 无 token / 401 / 403 / 429 / 网络错误 / 超时：标注 GitHub 段失败原因，继续生成本地段。",
  "  - 只输出元数据（指纹/模块/类型/状态/issue 号/版本/环境白名单/错误码/时间/尝试次数）；不输出 issue body 自由文本或草稿内容。",
  "  - 旧 issue 分类/评论/关闭与本地补传/重试均需用户明确批准；本工具不自动执行。",
  "",
  "退出码：0 报告生成（GitHub 失败或本地缺失也 0）；2 参数错误；1 报告写出失败等运行错误。",
  "",
].join("\n");

const VALUE_FLAGS = ["--repo", "--local-state", "--since-days", "--now", "--out"];

function usageError(message) { const e = new Error(message); e.usage = true; return e; }

function parseArgs(argv) {
  const out = { repo: GITHUB_REPO, localState: null, sinceDays: DEFAULT_SINCE_DAYS, now: undefined, out: null, json: false, noGithub: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") { out.help = true; continue; }
    if (a === "--json") { out.json = true; continue; }
    if (a === "--no-github") { out.noGithub = true; continue; }
    if (VALUE_FLAGS.includes(a)) {
      const v = argv[i + 1];
      if (v === undefined || v === "" || v.startsWith("--")) throw usageError(`缺少 ${a} 的参数值`);
      i++;
      if (a === "--repo") {
        if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(v)) throw usageError("--repo 必须是 <owner/name> 形式");
        out.repo = v;
      } else if (a === "--local-state") {
        out.localState = v;
      } else if (a === "--since-days") {
        const n = Number(v);
        if (!Number.isFinite(n) || n <= 0 || n > 3660) throw usageError("--since-days 必须是 0 到 3660 之间的数字（默认 7）");
        out.sinceDays = n;
      } else if (a === "--now") {
        if (!Number.isFinite(Date.parse(v))) throw usageError("--now 必须是可解析的 ISO 时间");
        out.now = v;
      } else if (a === "--out") {
        out.out = v;
      }
      continue;
    }
    throw usageError(`未知参数：${a}`);
  }
  return out;
}

function failUsage(message, json) {
  if (json) process.stderr.write(JSON.stringify({ ok: false, error: message, code: 2 }) + "\n");
  else process.stderr.write(`prw-feedback-triage: ${message}\n\n${USAGE}`);
  process.exitCode = 2;
}

async function main() {
  const argv = process.argv.slice(2);
  let args;
  try { args = parseArgs(argv); }
  catch (e) { failUsage(scrubTriageText(e && e.usage ? e.message : "参数解析失败", null), argv.includes("--json")); return; }
  if (args.help) { process.stdout.write(USAGE); return; }

  const report = await buildTriageReport({
    repo: args.repo,
    localStateFile: args.localState || defaultLocalStateFile(process.env),
    sinceDays: args.sinceDays,
    now: args.now,
    noGithub: args.noGithub,
    tokenProvider: () => defaultTokenProvider(),
    fetchImpl: globalThis.fetch,
  });
  const text = args.json ? JSON.stringify(report, null, 2) + "\n" : renderTriageMarkdown(report);
  if (args.out) {
    try { fs.writeFileSync(args.out, text, "utf8"); }
    catch (e) {
      process.stderr.write(`prw-feedback-triage: 报告写出失败（${e && e.code ? e.code : "error"}）\n`);
      process.exitCode = 1;
      return;
    }
  }
  process.stdout.write(text);
}

main().catch((e) => {
  process.stderr.write(`prw-feedback-triage: ${scrubTriageText(e && e.message ? e.message : e, null).slice(0, 300)}\n`);
  process.exitCode = 1;
});
