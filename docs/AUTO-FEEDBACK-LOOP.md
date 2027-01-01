# 自动反馈 Issue 统一流程机制（GitHub + 本地）

- 适用版本：dsh-prw 0.6.0（开发中，未发布 npm）及以上；本工具为只读聚合辅助，不自动写 GitHub、不自动重试上传。
- 配套工具：库 `lib/prw-feedback-triage.mjs`、CLI `bin/prw-feedback-triage.mjs`、测试 `test/prw-feedback-triage.test.mjs`。
- 方向依据：任务 `2027-01-01-prw-feedback-loop` 的 `PLAN-FROZEN.md` 与 2027-01-01 09:00 周报 `auto-feedback-triage-20270101/REPORT.md`。

## 1. 仓库口径（canonical）

- **canonical 反馈仓库 = `c27g58byzd-dev/prw`**。本工具默认只查询它；上传器常量 `GITHUB_REPO` 已经是它，上传行为不改。
- 结论与证据摘要（详见冻结计划 §1 与 2027-01-01 周报）：
  - 本地 `git remote -v` 的 `origin`、`package.json.repository/homepage`、README/文档链接、release 推送脚本均指向 `c27g58byzd-dev/prw`；
  - `lib/prw-auto-feedback.mjs` 的 `GITHUB_REPO = "c27g58byzd-dev/prw"`；本地 `$DSH_HOME/prw/auto-feedback.json` 的 issueUrl 指向它；
  - GitHub API 只读探查：该仓 created 2026-12-28、pushed 2026-12-31、最新 `a9b0a04 release: dsh-prw 0.5.1…`，有 4 条 open 的 `auto-feedback` issue；
  - 旧仓 `scrwzk2bzc-a11y/prw`（提醒里 `scrwzk2bzc-a11y/dsh-pjw` 重定向到它）created 2026-12-25、最后推送 2026-12-27、0 issues、无 0.5.x/0.6.0 提交，属早期旧仓库。
- **旧仓 `scrwzk2bzc-a11y/prw`：历史弃用——不查询、不回退、不写入、不归档**（本工具默认不查询；`--repo` 显式指定时按参数查询并在报告第二节标注非 canonical/旧仓）。
- 周报提醒（定时任务）由 Lead 维护为 canonical 仓库并纳入本地 state；本机制文档不修改任何 schedule。

## 2. 统一来源与指纹合并

- **GitHub 来源**：canonical 仓库中 `label=auto-feedback` 的 issues，`state=all`、按 `updated` 倒序、最多 5 页 × 100 条（不使用搜索接口，不重试失败请求）。只取元数据：issue 号、state、labels、comments、created/updated、标题中的 16 位 hex 指纹及类型/模块标签、body 中 JSON 块的白名单字段（`pluginVersion`、`errorClass`、`httpStatus`、`toolError`、`node`、`electron`、`platform`、`arch`、`dshVersion`、`profileKind`）。**不输出 issue body 或 title 的自由文本**。窗口内 `created` 标 `new`、`updated`（非新建）标 `updated`；同时保留全部 open 存量用于旧 issue 复核。
- **本地来源**：`$DSH_HOME/prw/auto-feedback.json`（`DSH_HOME` 未设时为 `~/.dsh/prw/auto-feedback.json`）的**全部 records**（object map 或 array），含 `failed` / `rate_limited` / `label_unverified` / `pending` / `uploading` / `drafted` / `unknown_outcome` / `uploaded`，无论有无 `issueNumber`/`issueUrl`。只读该文件；**不读取 `draftFile` 内容、不读取其他文件**；坏条目跳过并计入 diagnostics，时间戳 ms 转 ISO；不输出 `title`/`submissionId`/草稿等自由文本。
- **合并键 = fingerprint**（16 位小写 hex）：GitHub 取 title 末尾 16 位 hex，否则 body 中 `指纹：` 字段；本地取 record 的 `fingerprint` 或 object map key；都没有归 `unkeyed` 并计数，不参与唯一指纹计数。
- **统一指纹表**（每个指纹一行，GitHub issues + 本地 records 的并集）：GitHub issue 号/状态、本地状态/尝试次数/错误码/issue 号、分类、`oldVersion`、`duplicate`。
  - 分类码：`github_open`（有 open issue）、`github_closed`（仅有 closed issue）、`local_only_failed`（仅本地且无 Issue 凭据，状态为 `failed`/`rate_limited`/`label_unverified`）、`local_only_pending`（`pending`/`uploading`/`drafted`）、`local_only_unknown`（`unknown_outcome` 或未知状态）、`local_only_uploaded`（本地已有 Issue 凭据/已上传，GitHub 段可用但列表未命中）、`local_uploaded_unverified`（本地有 Issue 凭据但 GitHub 段不可用，未能核对）。
  - `oldVersion`：issue 的 `pluginVersion` 已知且 ≠ 当前 `package.json.version`（当前 0.6.0）。
  - `duplicate`：同指纹下 GitHub issue 多于 1 条；本地同指纹多条尝试合并到同一行，不重复计 fingerprint。
- **汇总**：GitHub open/closed、窗口新增/更新、按类型/模块/版本、环境分布（node/electron/platform/arch）、重复指纹数、未归类 unkeyed、本地状态计数、本地失败数、`local_only_failed` 数、待决定数；JSON 另含 `reviewHints`、`retryCandidates`、`otherLocalPending`、`decisions`、`boundaries`。

## 3. CLI 用法

```sh
node bin/prw-feedback-triage.mjs [--repo <owner/name>] [--local-state <path>] [--since-days 7]
     [--now <ISO>] [--out <file>] [--json] [--no-github] [--help]
```

- 默认：repo=`c27g58byzd-dev/prw`（`GITHUB_REPO`）；local state=`$DSH_HOME/prw/auto-feedback.json`；`--since-days 7`；当前时间；stdout 输出中文 Markdown 报告，`--json` 输出结构化 JSON（含 `schemaVersion`/`generatedAt`/`window`/`repo`/`currentVersion`/`github{ok,error,issues,…}`/`local{ok,file,records,…}`/`unified[]`/`summary` 等）。
- `--out <file>`：仅把报告写到该文件（与 stdout 内容一致；**不创建目录、不写其他文件、不修改本地 state**）。
- `--no-github`：不读取 token、不联网，GitHub 段标 `skipped_by_flag`，仍生成本地段。
- token：复用 `lib/prw-feedback-upload.mjs` 的 `defaultTokenProvider`（`PRW_FEEDBACK_TOKEN_FILE` → 桌面 token → `gh auth token`），只在内存使用；输出、错误与 diagnostics 均经过 token 精确替换 + 常见凭据形态脱敏。若本机 token 不在默认渠道，可设 `PRW_FEEDBACK_TOKEN_FILE` 指向单行 token 文件（只写位置/用法，不把 token 写进任何文档或报告）。
- **退出码**：`0` 报告生成（即使 GitHub 无 token/401/403/429/网络错误/超时或本地 state 缺失）；`2` 参数错误；`1` 报告写出失败等运行错误。
- 只读保证：仅向 GitHub 发 `GET`（`/repos/<repo>/issues?state=all&labels=auto-feedback&per_page=100&sort=updated&direction=desc`，分页最多 5 页）；不 `POST/PATCH/PUT/DELETE`、不评论/关闭/打标签、不重试上传、不写本地 state。
- 降级：GitHub 失败时 `github.ok=false` 并给出 `errorCode`/`error`，继续本地段；本地 state 缺失标 `missing`，不报错；本地 state 损坏标 `invalid_json`/`invalid_state`/`invalid_records` 并继续 GitHub 段。

## 4. 报告模板（Markdown，结论先行，十节）

1. 标题 / 运行时间 / 统计窗口 / 仓库 / 当前插件版本。
2. **一、结论摘要**：指纹总数、GitHub open/closed、窗口新增/更新、本地失败数、`local_only_failed` 数、待用户决定数；无新增且本地失败为 0（且 GitHub 段可用）时一句短报“本周无新增反馈、无本地失败记录”。
3. **二、仓库口径**：canonical `c27g58byzd-dev/prw`；旧仓 `scrwzk2bzc-a11y/prw` 弃用不查询。
4. **三、GitHub 段**：状态/错误码/token 来源（只写来源不写值）/页数/条数/diagnostics；表 `# / 指纹 / 状态 / 类型 / 模块 / 版本 / 环境 / 错误码 / 创建 / 更新 / 窗口`。
5. **四、本地段**：文件、状态（ok / missing / 不可用）、enabled、状态计数、diagnostics；表 `指纹 / 状态 / 类型 / 模块 / 尝试 / 错误码 / Issue / 更新时间`。
6. **五、统一指纹表**：`指纹 / GitHub / 本地 / 分类 / 旧版本 / 重复`（含 `local_only_failed` 等分类码）。
7. **六、维度汇总**：按类型、模块、版本、环境分布、重复指纹、unkeyed、本地状态。
8. **七、旧 issue 复核与处置建议**：open issue 列表 + 初步提示（需复核）+ 建议动作占位；说明五类分类由人工/周报执行者复核确定，脚本不自动写。
9. **八、本地失败与重试候选**：列出全部 `failed` / `rate_limited` / `label_unverified` 本地记录（含带 Issue 号的标签核对候选、无 Issue 号的补传候选）；`pending`/`uploading`/`drafted`/`unknown_outcome` 单列计数不进候选；仅列出，不自动重试。
10. **九、待用户决定**：本地失败补传/重试、旧 issue 复核处置、GitHub 不可用（无 token/401/403/429/网络/超时）、本地已上传未核对、本地 state 缺失等。
11. **十、只读 / 鉴权 / 边界**：不评论/不关闭/不重试/不打印 token；不输出自由文本；退出码口径；可选自动关闭默认关闭。

## 5. 旧 issue 生命周期与处置

- **五类标注（候选，需人工/周报执行者复核后确定）**：
  - `fixed_candidate`：当前 0.6.0 代码路径/测试显示已处理（工具对当前版本上报只给“需当前版本代码/测试复核”的候选提示）；
  - `transient_upstream`：如 503/timeout/network/rate_limit 等一次性上游故障（工具对 `server`/`timeout`/`network`/`rate_limit` 或 `kind=timeout` 给候选提示）；
  - `needs_repro`：信息不足/未知错误（工具在无其他提示时给候选提示）；
  - `stale_old_version`：**仅限旧版本 0.3.0 / 0.4.0-preview.1 且窗口内无新上报**（工具只对这些版本且窗口内无新增/更新的 open issue 给候选提示；0.5.1 等其他旧版本只给中性 `old_version` 提示，不自动归 stale）；
  - `duplicate`：同指纹多个 issue（工具对重复指纹给候选提示）。
- **复核顺序（按影响）**：运行中断 > 进度停滞 > 无上下文未知 > 未绑定超时。工具第七节只给初步提示，不按 updated 时间冒充优先级。
- **每条处置建议**必须写清：理由、当前 0.6.0 代码/测试证据、建议动作（`comment` / `close` / `keep-open` / `wait`）。脚本只产出事实与候选提示；根因/优先级详细分析由周报执行者补充，不编造。
- **用户审批闸门（默认只读）**：任何评论、关闭、打标签都必须得到用户明确批准（需用户批准后另行执行）；本工具和周报默认都不执行写操作。旧 issue 在获批前保持 open。
- **可选未来自动关闭机制（默认关闭，不实现）**：文档允许未来采用“连续 2 个周报周期建议关闭且用户未反对 → 再向用户确认是否授权自动关闭”的选项，但默认关闭、需用户另行明确授权后才可实现；当前版本不提供自动关闭/自动评论/自动打标签能力。
- 本次不归档旧仓、不修改任何 issue、不改上传器常量与行为。

## 6. 本地失败纳入与重试

- 本地 `auto-feedback.json` 的全部记录进入统一指纹表；其中 `failed` / `rate_limited` / `label_unverified` 同时进入第八节“本地失败与重试候选”，无论是否带 `issueNumber`：
  - 带 Issue 号 → 标签核对/修复候选（可能只需补标签/修复，不一定是补传）；
  - 无 Issue 号 → 补传候选（未出现在 GitHub 上）。
- `unknown_outcome` 不进重试候选，需人工核对是否已创建；`pending`/`uploading`/`drafted` 由上传器自身流程处理。
- **重试/补传属于对外写入（创建 issue）或状态变更：周报与本工具不自动执行，需用户明确批准后另行处理**（本条不实现自动重试）。
- 本地 state 只读；运行前后字节不变（由单测断言）。不读取 `draftFile` 或草稿目录。

## 7. 每周节奏

- 每周五 09:00（Asia/Shanghai）周报任务按只读方式运行：优先 `node bin/prw-feedback-triage.mjs --out <task>/REPORT.md` 生成事实底稿（无工具/无 token 时按原方式 GitHub API 只读 + 本地 state 读取并如实说明）；周报执行者补充根因/优先级分析、逐条旧 issue 处置建议（理由/当前版本证据/建议动作）与待用户决定项。
- 报告结论先行；无新增且无本地失败时短报；GitHub 鉴权/网络/限流失败如实报告并仍含本地段；报告路径沿用任务目录约定。
- 周报只读：不改代码、不写 GitHub、不自动重试、不派子代理/不启圆桌。

## 8. 只读 / 隐私 / 降级边界

- **只读**：仅 GET GitHub API；不 POST/PATCH/PUT/DELETE；不评论/关闭/打标签/编辑 issue；不自动重试上传；不写本地 state 或任何其他文件（`--out` 只写指定报告文件；不改 schedule/全局配置）。
- **隐私**：只输出元数据（指纹/模块/类型/状态/issue 号/标签/版本/环境白名单/错误码/时间/尝试次数）；不输出 issue body 或 title 自由文本、本地草稿内容、`draftFile`、`submissionId`、token 或常见凭据形态；错误/诊断/输出统一脱敏。
- **token**：仅从 `defaultTokenProvider` 渠道内存读取，不落盘、不打印、不进报告；仅说明来源。
- **降级**：无 token/401/403/429/网络错误/超时/分页失败 → 标注 `github.error`/`errorCode`（分页中途失败保留已取部分并标 `partial`），不崩溃、不重试风暴，仍输出本地段，退出码 0；本地缺失/损坏 → 标注并继续另一段。
- **测试保证（离线、不联网）**：`test/prw-feedback-triage.test.mjs` 用注入的 fake `fetchImpl`/`tokenProvider`/`now`/`readState` 与临时目录覆盖：本地解析（object/array/坏条目/缺文件/注入）、GitHub 正常/分页/401/403/429/网络/超时降级、窗口边界、指纹提取与合并分类、旧版本与 `duplicate`、候选提示口径、token 脱敏、只读（state 字节 hash 不变、仅 GET、无写方法）、CLI 退出码/`--help`/`--json`/`--out`/`--no-github`、Markdown 十节必含内容、文档静态断言。

## 9. 未做项（如实）

- 不自动评论、关闭、打标签、编辑 issue；不自动重试/补传本地失败；不自动归档或写入旧仓；不实现可选“自动关闭”（默认关闭）。
- 不在插件 UI / 周报定时任务中嵌入本工具（周报由定时提醒的 Lead 调用；schedule 的更新由 Lead 负责）。
- 真实 GitHub 写权限未使用（也不需要）；真实周报线上首次运行（下一个周五 09:00）尚未验证；真实 token 的只读 smoke 由 Lead 在验收时执行。自动化测试全部为注入式 fake，不发起真实网络请求。
- 不改上传器 `lib/prw-auto-feedback.mjs` / `lib/prw-feedback-upload.mjs` 行为与常量，不改法律文本/locale/许可，不 commit/push/publish（由 Lead 统一）。
- 本工具为开发辅助工具，按“现状（as is）”提供，不保证结果；不构成法律/金融/投资/税务/医疗等专业建议。
