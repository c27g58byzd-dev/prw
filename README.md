# PRW 项目推进自动化插件（dsh-prw）

> **一句话先说清楚**：PRW（dsh-prw）是装在 DeepSeek Harness 里的插件，给 AI 项目加一道把关流程——先把方向聊清楚、再动手，有人审查、进度看得见、断了能接。它还带一个独立的「日常模式」，装软件、整理文件、写文档这类小事可以直接交给它。模型、API Key 和额度由你的 DSH 提供，插件不含；可能收费，不保证结果。

> **版本区分**：当前 **dsh-prw 0.6.0 已发布 npm latest 与 beta（2027-01-01）**，标准安装不需要 `@beta`；**0.5.1 已发布于 npm latest 与 beta（2026-12-31），为上一版历史**，**0.5.0 为更早历史（2026-12-30）**；已发布 0.4.0-preview.2 是旧 beta 历史、**0.4.0-preview.3 从未发布**；0.3.0 是旧 latest 历史。0.6.0 含双语精简侧栏、上下文搬家/峰值错峰后端、自动反馈统一流程、OFM 等动态免费模型扫描、日常模式文章校审、fnOS 适配，并沿用 0.5.x 已发布的 P2 免费 PRW 与生产 client.js UI；已发布包内容以 npm 为准。

## 0.6.0 更新摘要（已发布 npm latest 与 beta，2027-01-01）

0.6.0 后端已提交（`f9c32dd`/`121e957`/`985f634`/`1a812cf`）；本次在已提交后端之上追加**双语侧栏 + 0.6.0 UI 精简生产化**（`client.js`、`lib/prw-stage-labels.mjs`、Host 字体路由 `GET/HEAD /api/prw-progress/fonts/noto-sans-sc.woff2`、测试与文档）；**0.6.0 已发布于 npm latest 与 beta（2027-01-01），未发布 GitHub release**（仅代码推送至 GitHub main）。以下列已提交的后端事实与本次 UI 事实：

- **intake 会话新鲜度检测（121e957）**：新增 `lib/prw-session-fresh.mjs`、`bin/prw-session-fresh.mjs`：`node bin/prw-session-fresh.mjs <sessionId> [--json]`（无参数读 `$DSH_SESSION_ID`；退出码 0=fresh / 1=not-fresh / 2=usage / 3=unknown / 4=invalid；真实用户消息轮数 ≤9 为 fresh，≥10 为 not-fresh，无数据为 unknown 保守）。`lib/prw-intake-gate.mjs` 的 `INTAKE_GATE_PROMPT` 增加规则：新 root 会话先运行该 CLI，fresh 时不得建议新开、按当前会话走澄清→go→圆桌/PRW，not-fresh 才可按旧规则建议新开，unknown 保守不循环建议；保留 go 门与 1–7 条。测试 `test/prw-session-fresh.test.mjs` 9 个 + intake 4 个。
- **峰值/谷值错峰（985f634）**：新增 `lib/prw-peak-hours.mjs`（默认规则 command-code + `deepseek/` 前缀，Asia/Shanghai 周一–周五 09:00–12:00、14:00–18:00 为峰值，其余时间与周末全天为谷值；支持自定义规则/跨午夜/异时区；配置 `$DSH_HOME/prw/peak-hours.json`，`auto` 默认 false；坏配置 fail-closed 不覆盖，写返回 409 `peak_hours_corrupt`；override 按 rootId；导出 `evaluatePeak/isPeakAt/nextTransition/resolvePeakForAgent/viewPeakStatus/peakAskPrompt` 等）。`lib/prw-auto-advance.mjs` 看门狗峰值门控：auto=true 时静默跳过注入并记 `peak_pause`（30 分钟节流）；非自动模式每个峰值窗口首次注入一次 `source:{kind:"prw-peak"}`，要求 Lead 用 `ask_user_question` 问三选项（暂停到谷值（默认）/继续本次/本时段继续）；`continue_window` 期间照常、`continue_once` 只放行一次、`pause` 静默、谷值自动恢复。`index.js`：timeout auto-resume 峰值无 override 记 pending、一次性谷值定时器 + ≤30s 有界重估、谷值/continue 触发 `[PRW 自动拉起]`、保留 3 次/10 分钟限流、running 或看门狗注入取消 pending、不打断运行中回合、不阻断手动消息；`lib/prw-auto-resume.mjs` 未改。API：`GET /api/prw-progress/peak?sessionId=…`；`POST /api/prw-progress/peak`：`{sessionId,action:"set-auto",auto:boolean}`、`{sessionId,action:"choice",choice:"continue_once"|"continue_window"|"pause"}`（仅 live PRW root；子会话/daily/未知 403；非峰值 choice 400 `peak_not_in_window`；坏配置 409）。CLI：`bin/prw-peak.mjs status|choice|set-auto`（可带 `--provider/--model/--now/--json`；`choice --root <id> --choice …`；`set-auto --root <id> --on|--off`；不联网不读凭据）。测试 `test/prw-peak-hours.test.mjs` 21 个。**UI**：设置页“自动错峰”复选框已真实接线（`GET/POST /api/prw-progress/peak` set-auto，默认不勾、无“规划中”、失败显示错误并回滚）；**峰值询问提示条/按钮仍属 Phase 2**（Lead 仍用 `ask_user_question`）。
- **上下文达阈值自动搬家（1a812cf，后端）**：新增 `lib/prw-context-handoff.mjs`、`bin/prw-context-handoff.mjs`、`test/prw-context-handoff.test.mjs`（32 tests），`index.js` 新增 `installContextHandoff` 与 `GET/POST /api/prw-progress/handoff`。配置 `$DSH_HOME/prw/context-handoff.json` 默认 `{enabled:true, thresholdTokens:1000000, minTokens:64000, maxTokens:2000000}`，原子写、BOM 容错、坏配置回退默认且不覆盖（写 409）；`effectiveThreshold = min(thresholdTokens, contextWindow)`，`pressureTokens >= effectiveThreshold` 触发；仅 `prw-lead` live root；安全边界 `agent/turn-stopping` 与 `agent/status idle`（running/工具调用中不触发）；手动 `migrate-now` 需 idle；每个 root 只成功搬一次；失败留旧会话并提示、5/10 分钟退避、3 次停手。HANDOFF 位置优先绑定任务目录（`status.watchSessionId===rootId`，否则 `<workspace>/.dsh/tasks/handoff-<rootId>/`），写 `HANDOFF.md`（0–8 共 9 节：现状+下一步唯一动作、任务与授权、文件总线、证据池、进度/未完成、踩坑/禁走、凭据位置、运行时状态、未验证/风险）+ `HANDOFF.json`；已有文件先归档 `handoff-archive/HANDOFF-<YYYYMMDD-HHmmss>.md|json` 再原子重写；文件总线/证据池含 sha256/bytes/mtime/purpose，敏感/符号链接/越界/超大跳过计数；自由文本脱敏 + 最终守卫（命中即 fail-closed）；凭据只写位置/用途/是否有效/2FA 本人，不读值。新会话 `agents.create({meta:{cwd:旧工作区, agentPreset:"prw-lead"}, agentOptions:{provider,model:旧根当前路由}, setup: agentPresets.mount(...)})` → `sessionTitle.rename(新会话, 规范名)` → 持久化 migrated → 新会话 `followup`（source.kind `prw-handoff`，只含路径/摘要，<1500 字符）→ best-effort；旧会话收到可见提示（新标题/新会话 id/HANDOFF 路径/“不会自动切换界面”）；失败回滚；持久化成功后 followup 失败保留 migrated/新会话并给旧会话“部分失败”提示。命名 `deriveMigratedTitle(oldTitle, today, existingTitles, opts)`：末尾 `YYYYMMDD`/`YYYY-MM-DD` 替换为北京当天 `YYYYMMDD`；无日期追加 `-YYYYMMDD`；空名 `PRW-YYYYMMDD`；冲突（不区分大小写）日期后依次 a…z；用尽 `handoff_title_exhausted` 不创建；默认 80 字节 UTF-8 预算截断前缀并保留日期/字母；重名范围 = 同工作区 live sessions + projcache + migratedRoots + 进程内预占。API：`GET /api/prw-progress/handoff?sessionId=`（live PRW root/child 可读，child `writable:false`，daily/非 PRW/未知 403）；`POST {sessionId, action:"set-settings", enabled?, thresholdTokens?}`、`{sessionId, action:"migrate-now"}`（running 409 `handoff_agent_busy`、已搬 409 `handoff_already_migrated`、标题用尽 409 `handoff_title_exhausted`、followup 失败 409 `handoff_followup_failed` 但新会话与 migrated 已保留；`enabled=false` 时手动仍可）。CLI：`node bin/prw-context-handoff.mjs status|settings|migrate --root <id> [--dry-run|--write] [--json]`（不联网不读凭据值；退出码 0/1/2）。
- **自动反馈统一流程（GitHub + 本地，本次）**：新增只读聚合库 `lib/prw-feedback-triage.mjs`、CLI `bin/prw-feedback-triage.mjs`、单测 `test/prw-feedback-triage.test.mjs` 与机制文档 [docs/AUTO-FEEDBACK-LOOP.md](docs/AUTO-FEEDBACK-LOOP.md)。canonical 反馈仓库为 `c27g58byzd-dev/prw`（旧仓 `scrwzk2bzc-a11y/prw` 历史弃用、不查询不写入）；周报把 GitHub `auto-feedback` issues 元数据与本地 `$DSH_HOME/prw/auto-feedback.json` 全部 records 按 fingerprint 合并为统一指纹表（含 `local_only_failed` 等分类、旧版本/重复标记、旧 issue 候选提示与本地失败重试候选）。工具**只读**：仅发 GET、不评论/不关闭/不打标签、不自动重试上传、不改本地 state、不读 draftFile、不输出 body 自由文本、不打印 token；旧 issue 处置与本地补传/重试均需用户明确批准；可选自动关闭默认关闭未实现。CLI：`node bin/prw-feedback-triage.mjs --out <file>`（退出码 0 报告生成 / 2 参数错误 / 1 写出失败）。0.6.0 已发布于 npm latest 与 beta（2027-01-01）。
- **日常模式接入文章校审（3a90a98，本次）**：`skills/daily-mode/SKILL.md` 与 daily persona 增加文章校审指引：用户要求校审文章/稿件/文案/引用文本时加载本机 `article-review` 技能（《文章校审规则 v1.2》：草稿预审默认、四层评分 40/30/20/10、分值恢复路径、单评自检声明、四类问题、≥2 分歧标注，报告 `article-review-<文章名>-<日期>.md`）；建议性预审、只读不改原稿、不套 PRW Review、不建 PRW 产物；不打包该技能，不可用时如实说明不伪造。
- **免费 PRW provider 列表刷新（f9c32dd）**：免费 PRW 开启/再次启用/revalidate 时清 `envCache` 重读 provider；`index.js` 用 `getProviderEnv` live 回调读 profile YAML；profile `allowedModels` 已追加 command-code 4 个免费模型（重启后生效；真实 provider 网络调用未重测）。
- **免费 PRW 扫描动态插件 provider（OFM 等，本次）**：新增 `lib/prw-free-dynamic.mjs`（DSH `ctx.llm` 只读 `listProviders()/listModels()` 发现运行时注册 provider，静态+动态去重、enable/再次 enable/revalidate/快检每次刷新、不可用降级 `dynamic_unavailable`；OFM 免费证据只读 `$DSH_HOME/our-free-model/` 公开目录/设置/availability 白名单字段；固定门顺序 免费证据→参数证据（≥100B，仅 2 个有公开目录来源）→文字/工具→实时 `allowedModels`→OFM availability 预检→有界动态 smoke；`appendAllowedModelsToProfile` 只接受带完整资格证明的条目并备份/哈希/继承权限）接入 `index.js`/`lib/prw-free-prw.mjs`/`lib/prw-free-detector.mjs`；新增 `test/prw-free-dynamic-ofm.test.mjs`（26 tests）与 [docs/FREE-PRW-DYNAMIC-PROVIDERS.md](docs/FREE-PRW-DYNAMIC-PROVIDERS.md)。**本机只读筛选结果：OFM 11 个模型 0 个合格（9 个 `params_unknown_or_lt_100b`，2 个 `not_in_allowed_models`），未修改 profile/`allowedModels`，未执行真实推理 smoke（门链在 allowedModels/参数门停止；当前观测 `lane.state=quota`）；不保证长期免费/不保证可用，详见文档。** 0.6.0 已发布于 npm latest 与 beta（2027-01-01）。
- **`status.json` 与双语架构（用户 2026-12-31 23:58 更新；取代“展示字段直接写中文”旧规则）**：原始内表/内置数据一律英文 canonical（默认 6 席名称/角度/描述、stage 枚举、内置标签与错误信息）；英文界面直接读取原始英文，中文界面由转译层（`lib/prw-stage-labels.mjs`、`client.js` 的 `rt.seat.*` 等）生成中文。写 `status.json` 时 `stage` 用英文规范值（`Roundtable planning` / `Plan review` / `Implementation` / `Self-test` / `Artifact review` / `WH verification` / `Lead acceptance` / `Completed` / `Paused` / `Blocked` / `Failed` / `Unknown`）；旧英文 slug（如 `lead-acceptance` / `artifact-review` / `plan-review` / `implementing`）与旧中文 stage 作为别名兼容读取，但新写入以英文规范值为准。`title`/`current`/`next` 等自由文本不机翻，按写入原文显示（可写中文或英文）。见 `templates/status.example.json`（`stage`: `Implementation`）与 `skills/multiagent-pipeline/SKILL.md` §6。
- **双语侧栏 + 0.6.0 UI 精简生产化（本次，`client.js`）**：状态标签双语静态表 `lib/prw-stage-labels.mjs`（12 条 `{key,zh,en,aliases}`；Host 项目视图附加非破坏 `status.stageLabel:{zh,en}`，原 `stage` 不变；中文输入中文界面保留原中文，英文/slug 归表内中文，未知原样，不翻译自由文本）；`client.js` 全量 zh/en 字典与英文术语（React `h()`+`t()`）；**语言单按钮切换**（中文界面按钮显示 `EN`，English 界面显示 `中文`；默认未手动选择时内部只读跟随 DSH 语言（`ctx.locale.getSnapshot().active`/订阅，回退 `document.documentElement.lang`，不可得回退中文），失败/非 zh/en 回退中文；手动选择持久化 `dsh-prw.ui-prefs.v1.langPref=zh|en`）；**侧栏 UI 精简**：`4 页签`（项目进度/圆桌/证据池/设置，`留言板移除`、后端 board API/数据保留；旧 `defaultTab:board` 迁移为 `project`）、`联系方式进设置`底部、自动上传反馈默认勾选展示、免费 PRW 单一入口（唯一 `data-prw-free-switch` 复选框，删独立区块标题/开启按钮/取消关闭按钮，保留只读状态折叠、candidates/adopt/仅启用时显示的重新验证）、模型选择 Lead 行精简、`自动错峰`复选框真实接线 `GET/POST /api/prw-progress/peak`（默认不勾、无“规划中”、失败显示错误并回滚）、删除英文原文折叠/关键词提示（`stage` 用 Host `stageLabel[lang]`，缺失回退原 stage；其余自由文本原样显示）；**强力去啰嗦**：可见层只留区块标题 + 控件行 + 短状态 + 至多一句短提示，规则解释/长说明/看门狗/上传细节/同意门说明收进默认折叠的“查看说明 ▸”与“规则与安全说明”，免责声明保留短可见行 + 可展开完整条款（含 D1“依法不得排除或限制的责任…不受影响”句；中文显示本机记录条款原文，English 折叠内完整英文合规文本 + 本机记录条款原文），联系与社区只留群号 + 常显二维码（120px 白底圆角带留白，不折叠）与短说明“扫码加入 · 自愿加入 · 群里勿发 Token、密码、API Key” + 说明折叠；UI 免责声明（折叠内）扩展参考 OSS/Apache/MIT 的 AS IS/无默示保证/间接损失责任限制与通用 AI 开发工具条款（AI 输出可能不准确需自行复核、第三方模型/API 按其条款与计费规则、用户负责数据备份/密钥/访问控制/使用合规），D1 句保留；DISCLAIMER.md/terms/consent 版本与 hash 未改；**选中文字修复**：注入 `[data-prw-root]::selection/[data-prw-root] ::selection` 与 `::-moz-selection` 高对比（背景 `#2563eb`、文字 `#ffffff`、`-webkit-text-fill-color`，对比度约 5.2:1）并显式 `user-select:text`；**严格字号层级**：`FS` 常量 panel 18 > page 16 > section 15 > card 14 > sub 13 > item 12.5 > body 12 > small 11.5 > meta 11 > micro 10.5 > badge 10（父级严格大于子级，正文 ≥12px、meta ≥11px、badge ≥10px；设置/项目阶段-分组-任务/证据池/圆桌层级有测试）；窄侧栏长英文换行（flexWrap/wordBreak/overflowWrap/minWidth 0）。
- **字体（本次，唯一字体来源）**：界面字体 Noto Sans SC（SIL Open Font License 1.1，免费可商用，版权归 Adobe/Google；许可证全文见 `assets/fonts/OFL.txt`）；`assets/fonts/NotoSansSC-VF.woff2`（7,783,644 字节，variable 100–900）随插件打包，`package.json.files` 已加 `assets`；Host 新增公开只读路由 `GET/HEAD /api/prw-progress/fonts/noto-sans-sc.woff2`（相对插件根定位、`font/woff2`、`public, max-age=31536000, immutable`、`Content-Length`、无需同意门、非 GET/HEAD 405、跨源 403、缺失 404、无路径参数）；`client.js` 注入 `@font-face`（`font-display: swap`）并对 `[data-prw-root]` 及按钮/输入/下拉/textarea/summary/option/code/pre 统一 `font-family: "Noto Sans SC", "Source Han Sans SC", "Noto Sans CJK SC", sans-serif`，无外部字体 CDN/网络请求、无专有系统字体名；真实浏览器加载字体尚未人工走查（静态/路由/字节测试证明）。
- **未包含 / 未做（0.6.0，仅 Phase 2，如实）**：峰值询问提示条/按钮（Lead 仍用 `ask_user_question`）、搬家设置控件、搬家后自动切换前端会话（Host 无切前端接口）。`status.json` 的 `stage` 新写入用英文规范值（旧英文 slug 与旧中文 stage 作为别名兼容显示）。**真实端到端 / 桌面走查未验证**：真实 DSH 桌面端到端搬家（真实 1M 压力触发、真实 `agents.create` + preset mount + rename + followup）、真实 provider 网络检测、真实时间到点峰值暂停/恢复长时观察、真实桌面侧栏逐项点击与字体视觉走查；自动化以 fake ctx/fake React 按 DSH 源码签名与渲染测试验证（未在真实 DSH 桌面逐项点击）。`execution-plan` 仍为 PM-24 未跟踪占位文件（未提交、未纳入 0.6.0）；日常模式自动推进、`progress-table` 钩子仍未实现。**0.6.0 已发布于 npm latest 与 beta（2027-01-01），未发布 GitHub release**；tarball shasum 以 `npm view dsh-prw@0.6.0 dist.shasum` 为准（不在此写死）。

**文档与规则同步状态（0.6.0）**：`README.md`、`PREVIEW.md`、`CHANGELOG.md`、`skills/multiagent-pipeline/SKILL.md`、`skills/prw-decision/SKILL.md`、`lib/prw-roles/lead.mjs`、`cordis.patch.yml`（PRW persona）、`docs/ARCHITECTURE.md`、`docs/ONE-PAGE.md`、`docs/SIDEBAR-V2.md` 与两份 `docs/*.html` 状态提示、6 个既有测试文件（含 `test/daily-mode-static.test.mjs` 的 PRW 块差异守卫允许清单更新）与新增 `test/prw-v060-docs-rules.test.mjs`、`templates/status.example.json` 已同步 0.6.0；仓库外全局 `~/.dsh/AGENTS.md`、全局 skills 与 profile persona 由 Lead 另行同步（不在本版本仓库范围）。

## 0.5.1 历史摘要（已发布 npm latest 与 beta，2026-12-31；0.6.0 发布前为 latest）

- 大白话简介/插件市场描述替换（去术语墙，用户可见一目了然）；中英文 locale 与 package description 已同步（候选 A）。
- 无代理/国内镜像安装与 latest/beta 说明（见下方「安装与开始」）；0.5.1 的 shasum 以 `npm view dsh-prw@0.5.1 dist.shasum` 或镜像页面为准。
- 含 em dash 等排版符号的英文 stage 中文可读化修复（`61143ab`）。
- 发布后文档更正（0.5.0 tarball 已定格，0.5.1 为最新）。
- 0.5.0 全部功能沿用（圆桌/成本席/免费 PRW/付费兜底/JSON 兼容/展示兼容/中文可读化/MITNC-1.1）。

## 0.5.0 功能摘要（历史版本，已在 0.5.1 包含）

0.5.0 汇总 0.4.0-preview.3 之后已提交的插件能力（只列已实现；逐项明细见 CHANGELOG.md「0.5.0」条目）：

- **圆桌规划（Lead 主持）**：默认 6 固定席（方案席/安全/用户视角/质疑席/任务划分席/成本）+ 任务级自定义席（名称+角度+可选提示词，增删停下一轮生效，开轮快照）；各席只从本席视角发言；**成本席最小可实现动作审查**与硬门槛冻结（质疑席无新成立异议 + `costQuestionsClosed=true` + `minimalEvidenceComplete=true`）；侧边栏「圆桌」页签显示真实配置/记录/冻结记录；`GET/POST /api/prw-progress/roundtable-seats`（live PRW 根可写、子会话只读、原子写、损坏 fail-safe）。
- **JSON 宽容读取与展示兼容**：`lib/prw-json-compat.mjs` 容忍 UTF-8 BOM/CRLF/首尾空白（错误只报行列，不回显原文）；任务/圆桌/付费兜底/共享状态读取器同步兼容；旧 schema/坏字段不丢任务；`lib/prw-display-compat.mjs` 只读归一 status/`blocks`/旧 `execution-plan`，无 plan 不伪造进度；`GET /task` 附 `executionView/warnings/degraded`；双口径百分比（status 与 plan）并列警示、不偷改任务文件。
- **付费兜底（可能收费）**：设置区可配置单条付费兜底路由（`POST /api/prw-progress/models {action:"set-paid-fallback"}`，仅 live PRW 根 + 实时 allowedModels 校验）；首次真正需要时快照 Lead 当前路由，之后绝不自动改（已有文件含损坏不覆盖，仅显式设置可改）；免费 PRW 开启且手动 pin/已验证免费都不可用时用于新派发；失败停报、不链式换付费、不冒充免费；手动 pin 优先；免费复验通过后新派发回切免费；`GET /models` 返回 `paidFallback`；日志明确“付费兜底（可能收费）”；`GET`/子会话/关闭态不写盘。
- **侧边栏生产 UI 增量**：项目页兼容视图（按 kind 渲染、诊断折叠、⚠ 标记、双口径警示、100% 核对）；付费兜底设置卡；刷新条（1s ticker 每 5 tick 轮询 + 失败/过期/visibilitychange）；设置页长说明折叠；中文可读化（英文 stage/current/next 给中文提示 + 原文默认折叠 `<details>`，对象型 blockers 不丢，混合中文不误判）；React #31 空白修复（run-record 对象 detail 等动态 child 归一为字符串）。真实桌面 GUI 重载/目视由用户/Lead 确认。
- **模型目录动态扫描**：免费检测遍历 profile 中**所有已配置 provider**（不再只认固定 4 个）；已知 provider 保留默认端点/配置 baseURL 覆盖；通用 provider 仅显式零价价格字段（两侧严格 0）+ 明确工具证据，缺失/非法 fail-closed；每个已配置 provider 结果均列出；严格价格解析拒绝 bool/空数组/空白；NVIDIA 仍以 Free Endpoint 徽章为证据。本机 profile 的 `allowedModels` 已补入当前默认路由 `vercel-ai-gateway/deepseek/deepseek-v4.1-flash`（配置侧变更，需重载生效）。
- **许可证**：当前仓库/0.5.0 采用 **MIT + No Capture License (MITNC-1.1)**（源码可用，非 OSI 开源；`package.json` license 为 `SEE LICENSE IN LICENSE`）；已发布旧版本（0.4.0-preview.2 及更早）仍按当时随包的 MIT 许可。

**0.5.0 未实现边界（历史口径；0.6.0 更新见上）**：上下文达阈值自动搬家在 0.5.x **未实现**，0.6.0 已落地**后端**（`lib/prw-context-handoff.mjs`、CLI、API；UI 控件/自动切换前端会话与真实桌面 E2E 未做）；日常模式自动推进**仍未实现**（daily-mode 不运行 PRW 看门狗/自动推进）；`progress-table` 钩子**仍未实现**（仓库无该钩子）；`execution-plan` 模块仍属 PM-24 的未跟踪占位文件，未提交、未纳入 0.5.0/0.5.1/0.6.0。

**文档同步状态**：0.5.x 时 `docs/ARCHITECTURE.md`、`docs/ARCHITECTURE.html`、`docs/ONE-PAGE.md`、`docs/ONE-PAGE.html`、`docs/SIDEBAR-V2.md`、skills/角色 prompt/cordis 未同步到 0.5.0；**0.6.0 已同步**：docs 三份 md 与两份 html 顶部/新增 0.6.0 现状块，skill（§15 新规则 + P2 状态修正）、Lead prompt、cordis persona、README/PREVIEW/CHANGELOG 与测试断言均已更新；仓库外全局 AGENTS/skills/profile persona 由 Lead 另同步。

> **历史说明**：下文标注 0.4.0-preview.3 的段落（圆桌席位、P2 更正/口径、侧边栏）是该未发布预览快照当时的历史记录，已被本文件顶部的 0.6.0 口径取代；历史版本记录保留不改写。


> 流程名：**PRW**（Project Review Workflow）；执行层审查角色叫 **Review**。npm 包名 `dsh-prw` 与仓库 slug `dsh-prw` 是已发布/已提交市场的稳定技术标识，继续保留以避免安装链接、Issue 和市场收录断掉；面向用户的流程、角色、文档、按钮和 CLI 均用 PRW 命名。
>
> 另提供与 PRW **并列、独立、用户自选**的「日常模式」`daily-mode`：用于安装/卸载/升级、配置、整理/删除文件、日常干活、总结/归纳、写文件、日常文书等单点事务；不启用 PRW 流程。见下文「日常模式（daily-mode）」。

本项目授权 [DSH Plugin](https://dsh-plugin.org/) 收录本仓库，并在该站展示插件信息。

## QQ 用户群（799310080）

QQ 群号：**799310080**（自愿加入；手机 QQ 扫码或搜索群号即可加入）

<img src="docs/assets/qq-group-799310080.png" alt="QQ 用户群 799310080 二维码" width="220" />

群里请勿发送 Token、密码、密钥等敏感信息。

## 它做什么

给 DeepSeek Harness 一套固定、可自驱的交付流程：

1. **圆桌规划（不走 PRW）**：Lead 主持（兼任，不占席、不替代方案席起草、不负责挑错）；默认 6 固定席=**方案席**（只就方向和可行性起草方案，各席只从本席视角充分发言、不替其他席位权衡）、**安全 / 用户视角 / 质疑席 / 任务划分席**（各按本席职责充分提要求与改进；质疑席独立提出有证据的新异议；任务划分席任务树/并行脉动串行），**成本**（压轴，做最小可实现动作审查：其他席位充分发言后逐项审查/提问，要求证据证明提议不可再精简）；还可配置自定义席位（名称+角度+可选提示词，自定义席排在成本席之前，增删下一轮生效）。循环到**质疑席提不出新的成立异议 + 成本席最小可实现动作问题全部闭环 + 所有保留提议有不可再精简证据**，冻结 `PLAN-FROZEN.md`。圆桌不执行；工程实现/安全方案/交付/执行由之后的 PRW 阶段负责。
2. **PRW 执行**：Lead 把冻结方案转 `task.md` → PM 拆步骤、写方案与代码 → Review 审方案和代码 → WH 通过后执行并反馈 → Lead 最终验收。规划已由圆桌放行，PRW 不再重审方案；执行中事实/方案不可行才带新证据回圆桌更新冻结稿。
3. **Review 守界审查**：以 `PLAN-FROZEN.md` 为唯一方向，先审实施计划是否越界/偷换路线/放宽验收，再审代码/产物是否按过审计划落地；输出 `PASS / FAIL / BLOCKED` + 证据 + 沿用原五维评分（方向30/可行30/工程15/风险成本10/交付15；L2≥85、L3≥90，方向或可行<75退回）；不重审方向与可行性。
4. **自驱 + 防卡**：授权范围内不问用户；默认 **300 秒**看门狗（只查空转/停转/漂移，异常直报 Lead，正常静默）；无人值守写 `RUNBOOK.md` 并自动续跑；阻塞先自查同工作区（包括其他会话留下的成功证据）；只有外部登录/2FA、付费/额度、凭据交接、对外发布、越权/不可逆、改目标等硬停才找用户。
5. **搬家文档**：跨会话、上下文快满、交接/换机时必须有 `HANDOFF.md`（目标/边界/验收、完成与未完成、下一步唯一动作、现场路径、坑、子代理/schedule 状态、**凭据与登录方式**）。凭据只写账号、登录方法、存放位置、有效性、2FA 本人动作和换机重登；**绝不写密码、token、cookie、私钥或恢复码的实际值**。

> **P2 更正（2026-12-29，历史快照；P2 已随 0.5.0 发布，0.6.0 已发布于 npm latest/beta（2027-01-01）；0.5.1 为上一版历史）**：仓库 0.4.0-preview.3 首次实现免费 PRW P2 后端/API/检测/路由观测/规则文本与**生产 client.js UI（已同步用户确认的 demo rev.13；preview.3 未发布 npm，已并入 0.5.0 发布；已发布 0.4.0-preview.2 仍为旧行为，历史）**：开启时一次完整检测；FREE_SILENT 零扫描零定时；仅 DEGRADED 每 300s 快检（candidate/negative/unknown，不授 verified、不替换手动 pin）；默认/关闭零扫描；手动优先、Lead 不计触发/不保证免费；自动角色无有效已验证路由时阻止新派发、不付费兜底；FREE_SILENT 下 provider 静默转收费是固有限制。详见 PREVIEW.md、skills/multiagent-pipeline §7/§14。

> **P2 口径**：自动推进看门狗不扫描/不监测免费模型列表（仅插件自有绑定任务 300 秒巡检 + 超时内部拉起）；免费降级快检是免费 PRW 自己的独立策略定时器（仅 DEGRADED、每 300s、与自动推进开关无关），默认/关闭零扫描。
> **圆桌新增：任务划分席（Task-Split）**：提出**任务树**和每层执行形态（并行/脉动/串行）；**优先并行、尽量多进程**，串行/脉动必须写原因。大任务可并行，每个大任务内部还可继续并行/脉动/串行；叶节点规模不得超过当前免费模型已验证最大规模（有证据/账本，无证据先最小块试）。写范围冲突的并行块不允许。输出 `TASK-SPLIT.md`。

## 三层架构

> 完整可编辑架构（2026-12-27）：[文字/Mermaid 版](docs/ARCHITECTURE.md) · [可编辑图形版](docs/ARCHITECTURE.html)（浏览器打开，点「✏️ 开启编辑」可改文字并导出修改版）。
> 想快速看懂：[PRW 一张图（可编辑思维导图）](docs/ONE-PAGE.html) · [简明文字版](docs/ONE-PAGE.md)。

- **顶层 Lead**：确定目标、顶层规划、全过程防漂移/监控、最终验收。
- **执行层**：PM（任务拆解、防漂移、做方案 & 代码）；Review（方案 & 代码审查）；WH（Review 通过后执行并反馈）。
- **监控层（300 秒看门狗）**：检查是否空转、停转、漂移；有异常直接向 Lead 汇报，无异常静默。
- **两条临时线，用完就弃**：圆桌线由 Lead 主持，产出 PLAN-FROZEN.md 后圆桌各席视角立即解散；PRW 线只用冻结案启动，交付/放弃后解散；两线不共用角色/上下文。

## 圆桌席位（0.5.0 起已发布；0.6.0 沿用）

> 以下细则为 0.4.0-preview.3 首次落地时口径（preview.3 已并入 0.5.0 发布）；0.6.0 已发布于 npm latest/beta（2027-01-01），0.5.1 为上一版历史，圆桌席位逻辑未改。

- **默认 6 固定席**：方案席（方案提供者）、安全、用户视角、质疑席、任务划分席、**成本**（压轴，做最小可实现动作审查）——全部固定参与，**不可移除/停用/改名/移动**（UI 复选框锁定、无移除按钮；写 API 对默认席的 toggle/remove 一律 400 `roundtable_seat_fixed`）。**主持人由 Lead 兼任并显示**（不是默认席位、不占席、不替代方案席起草、不负责挑错）。
- **自定义席位**：名称* + 角度/关注点* + 可选提示词（名称≤30 / 角度≤80 / 提示词≤600 字，屏蔽控制字符，重名/保留名拒绝，最多 12 席）；先共用当前模型，只改角度/提示词；可新增/停用（启用）/移除；增删在**下一轮生效**、不打断当前圆桌。API 只支持 `add` / `toggle` / `remove`（无改名/改角度端点）。自定义提示词从属于规则、默认 6 席职责与安全底线，不得替代默认席或授予执行/派发权限。
- **圆桌页（侧边栏第 2 个页签）**：5 个页签=项目进度 / 圆桌 / 证据池 / 设置 / 留言板；daily-mode 仍隐藏 PRW 入口/面板（不渲染圆桌）。圆桌页显示主持人行、真实席位卡片（名称/角度/职责/状态/提示词摘要）、新增表单与校验、下一轮参与摘要、本轮参与快照、各席真实记录与冻结记录；无记录时显示「尚无圆桌记录（待命）」，不显示任何演示假数据。子会话只读（控件禁用）。
- **持久化（按任务）**：`<task>/roundtable/seats.json`（自定义席配置，schemaVersion 1 + revision + updatedAt + custom[]；默认 6 席不存文件；原子写：同目录临时文件 + rename；损坏 → fail-safe 回默认 6 席并告警、写动作 409 `roundtable_seats_corrupt` 不覆盖损坏文件）；`<task>/roundtable/ROUNDTABLE.json`（Lead 写：`current{round,status,seats,records[]}` + `frozenRounds[]`；`current.seats` 与 `frozenRounds[].participants` 是**开轮快照**=默认 6 席 id + 当时已启用自定义席 id，整轮固定；`records[].seatId` 必须属于当轮快照；缺默认席→如实告警不补造；损坏→如实提示不可读、不显示进度；不做写 ROUNDTABLE 的 API）。格式见 `skills/prw-decision/SKILL.md` 与 `docs/SIDEBAR-V2.md` v2.4。
- **Host API**：`GET /api/prw-progress/roundtable-seats?sessionId=&id=`（live PRW 根或子会话可读，子会话 `writable:false`；daily/非 PRW/未知 403 `roundtable_seats_scope_unavailable`；未知任务 404 `roundtable_seats_task_unavailable`）；`POST /api/prw-progress/roundtable-seats {sessionId,id,action:"add"|"toggle"|"remove",...}`（仅 live PRW 根可写：`resolveLiveRoot` 且 `!isChild && rootId===sessionId`；只读白名单字段，额外 scope 字段忽略；同意门未过 403 `consent_required`）。错误码：`roundtable_seat_invalid`(400)、`roundtable_seat_action_invalid`(400)、`roundtable_seat_fixed`(400)、`roundtable_seat_name_taken`(409)、`roundtable_seats_limit`(409)、`roundtable_seat_not_found`(404)、`roundtable_seats_corrupt`(409)。`route()` 的错误序列化做加法修复：`err.code` 存在时 JSON 附加 `code`（既有 `/models`、`/free-prw` 的 coded 4xx 现在也带 code；未挂 code 的错误响应不变）。
- **圆桌流程与多子代理**：Lead 做圆桌时读任务席位配置并写 `ROUNDTABLE.json`（规则已同步到 `skills/multiagent-pipeline`、`skills/prw-decision`、Lead 角色 prompt、`cordis.patch.yml` persona、README 与全局 AGENTS/skills）；各席是 Lead 组织的席位视角并如实记录，不新增派发工具/后门；若用现有受控能力取独立子代理意见须在记录如实标注。执行角色 PM/Review/WH 不进圆桌默认席位；圆桌不执行。**含自定义席的真实 Lead 圆桌执行（真实模型会话）未端到端验证**；已做的是规则文本/prompt/cordis 断言 + Node 假 React/stateful 测试（demo 本身有 headless Edge CDP 23/23（demo rev.4）；生产 UI 未做 headless CDP，也未在真实桌面 DSH GUI 重载验证，需重载插件后由用户/Lead 确认）。
- **测试**：`test/prw-roundtable-seats.test.mjs`（unit：6 席固定/校验/增删停/原子写/损坏 fail-safe/快照语义/ROUNDTABLE 读取）、`prw-roundtable-seats-host.test.mjs`（Host API/作用域/同意门/额外字段忽略/快照不被配置改写/route code 加法修复）、`prw-roundtable-ui.test.mjs`（假 React 渲染：固定席锁定、主持 Lead、自定义增删停、真实记录/无假数据/损坏/只读/无旧称呼）、`prw-roundtable-stateful.test.mjs`（hooks + mock fetch：GET/POST 真实 body、客户端校验、服务端 409 不乐观、轮询不冲表单、损坏/只读）、`prw-roundtable-docs.test.mjs`（版本/现行文档/规则/全局/旧术语扫描/ demo 哈希）；旧 `prw-sidebar-v2-{ui,stateful}`、`prw-g1-instructions`、`daily-mode-static` 断言同步 5 页签/新文案。

## 0.6.0 新增命令、接口与字体路由速查（后端已提交；UI 已接入自动错峰/字体等，见上）

> 列出 0.6.0 后端入口、字体同源路由与 UI 现状；UI 已接入自动错峰复选框、双语单按钮与字体，峰值提示条/搬家设置控件/自动切换会话仍属 Phase 2，详见上方「0.6.0 更新摘要」。不联网、不读取凭据值。

```sh
# 会话新鲜度（intake 门）：无参数读 $DSH_SESSION_ID；退出码 0=fresh / 1=not-fresh / 2=usage / 3=unknown / 4=invalid
node bin/prw-session-fresh.mjs <sessionId> [--json]

# 峰值/谷值（不联网不读凭据）；status 可带 --provider/--model/--now/--json
node bin/prw-peak.mjs status
node bin/prw-peak.mjs choice --root <rootId> --choice continue_once|continue_window|pause
node bin/prw-peak.mjs set-auto --root <rootId> --on|--off

# 上下文搬家（status 可省略 --root；settings 可带 --enabled on|off --threshold <n>；migrate 需 --root <id> 且 --dry-run 或 --write；退出码 0/1/2）
node bin/prw-context-handoff.mjs status [--root <id>] [--json]
node bin/prw-context-handoff.mjs settings --root <id> [--enabled on|off] [--threshold <n>] [--json]
node bin/prw-context-handoff.mjs migrate --root <id> --dry-run|--write [--workspace <dir>] [--title <text>] [--json]

# 自动反馈统一只读周报（GitHub + 本地；只读 GET、不改 state；退出码 0 报告生成 / 2 参数错误 / 1 写出失败）
node bin/prw-feedback-triage.mjs [--repo <owner/name>] [--local-state <path>] [--since-days 7] [--now <ISO>] [--out <file>] [--json] [--no-github]
```

| Method | Path | 作用 | 作用域 / 主要错误 |
|---|---|---|---|
| GET | `/api/prw-progress/peak?sessionId=…` | 峰值/谷值状态、auto、当前 override、规则与下次切换时间 | 会话作用域；坏配置 409 `peak_hours_corrupt` |
| POST | `/api/prw-progress/peak` | `{sessionId,action:"set-auto",auto:boolean}` 或 `{sessionId,action:"choice",choice:"continue_once"\|"continue_window"\|"pause"}` | 仅 live PRW root；子会话/daily/未知 403；非峰值 choice 400 `peak_not_in_window`；坏配置 409 |
| GET | `/api/prw-progress/handoff?sessionId=` | 搬家状态/配置/上次迁移/失败计数等视图 | live PRW root/child 可读（child `writable:false`）；daily/非 PRW/未知 403 |
| POST | `/api/prw-progress/handoff` | `{sessionId,action:"set-settings",enabled?,thresholdTokens?}` 或 `{sessionId,action:"migrate-now"}` | 仅 live PRW root；running 409 `handoff_agent_busy`、已搬 409 `handoff_already_migrated`、标题用尽 409 `handoff_title_exhausted`、followup 失败 409 `handoff_followup_failed`（新会话与 migrated 已保留）；`enabled=false` 时手动仍可 |

## 包含

- **4 个技能（随包交付）**
  - `multiagent-pipeline` — PRW 主流程：圆桌入口、角色、自驱、看门狗、RUNBOOK/RESUME、搬家文档、L0 安全边界、硬停（仅 PRW）。
  - `prw-decision` — 圆桌方法：Lead 主持；默认 6 固定席（方案席/安全/用户视角/质疑席/任务划分席/成本，成本压轴做最小可实现动作审查）+ 自定义席；各席只从本席视角充分发言、不替其他席位权衡；质疑席提有证据的新异议；成本席在其他席位发言后逐项审查/提问，要求证据证明提议不可再精简；无新成立异议 + 成本席问题全部闭环 + 所有保留提议有不可再精简证据→冻结 `PLAN-FROZEN.md`；不套 PRW（仅 PRW）。
  - `review` — Review 的方案 & 代码审查：实施计划门 + 代码/产物门（仅 PRW）。
  - `daily-mode` — 日常模式操作指引：查证→最短可行步骤→实际验证→简明报告 + 安全确认（只服务日常模式；daily 的 `tool-skill.excludedSkills` 排除上面三个 PRW 流程技能）。
- **2 个并列、独立的用户可选 Agent 预设**
  - `prw-lead`（显示名 **PRW**；保留 id 兼容旧 `prw-lead` 根会话）。顶层 Lead、PM、Review、WH 与未来角色都是 PRW **内部角色**（`lib/prw-roles/*.mjs` + `lib/prw-role-table.mjs` + `lib/prw-role-runtime.mjs` 在 `agent/created` 装配职责段与继承工具掩码），**不再注册为 DSH Agent preset**、不出现在名册/模式列表。内部派发只用 PRW 自有工具 `prw_delegate({role, task, label?})`：`lead → pm`、`pm → review | wh`；`review/wh` 为叶子不可再派；旧 `subagent`/`agent_preset` 枚举已删除（旧四 preset 现状已移除，见 `docs/MIGRATION-SINGLE-ENTRY.md`）。
  - `daily-mode`（显示名 **日常模式**，order 30）：**不是 PRW**。单一直接执行者；不挂 PRW 角色工具/派发/子代理控制，不装配 PRW 角色；工具面为通用文件/终端/搜索/jobs/普通 schedule/goal/web/cordis/skills/plugin manager/market/document/todo/ask-user/present 等（按最小可行配置）。PRW 的 `prw-lead` 唯一入口语义不变。

## 安装与开始

要求：DSH `^0.4.0-rc.1`，Node.js ≥20。

```sh
dsh plugin --profile web add dsh-prw
```

**当前 npm 已发布最新为 0.6.0**：标准安装直接解析 `latest` → 0.6.0，**无需 `@beta`**（`dsh-prw@latest` / `dsh-prw@beta` 现在也都是 0.6.0；0.5.1 为上一版历史）。**0.6.0 已发布于 npm latest 与 beta（2027-01-01），未发布 GitHub release**（仅代码推送至 GitHub main）；tarball shasum 以 `npm view dsh-prw@0.6.0 dist.shasum` 为准（不在此写死）。DSH 桌面版在 **「插件」页** 按包名 `dsh-prw` 安装/更新：已安装旧版时执行「更新」（或刷新后重启 DSH；以 DSH 版本界面为准）。安装后**重启 DSH**（或由官方 `plugin_manager` 重载），新建会话在模式选择器里选 **PRW**（`prw-lead`）或 **日常模式**（`daily-mode`）：
- 选 **PRW**：把任务告诉它 → 它先走圆桌规划 → 质疑席无新异议 + 成本席问题全部闭环 + 所有保留提议有不可再精简证据 → 冻结 PLAN-FROZEN → 再进 PRW 执行（不再有 PM/Review/WH 模式可选）。
- 选 **日常模式**：直接说单点事务目标 → 它查官方手册/帮助/本地文档 → 用最短可行步骤操作 → 实际验证 → 简明报告。见下节。

### 无代理 / 中国大陆网络安装

安装卡点通常是 npm 源的可达性：插件包本身**无 dependencies、无 install 脚本、运行时不下载 GitHub 文件**，只要能连上 npm 源（npmjs 或国内镜像）即可。没有代理的机器可任选一种方式：

1. **临时使用国内镜像（只对当前终端生效）**，再执行标准安装：
   ```powershell
   $env:NPM_CONFIG_REGISTRY = 'https://registry.npmmirror.com'
   dsh plugin --profile web add dsh-prw
   ```
   ```sh
   # Bash / sh
   NPM_CONFIG_REGISTRY=https://registry.npmmirror.com dsh plugin --profile web add dsh-prw
   ```
2. **写入该机 `~/.npmrc`**：加一行 `registry=https://registry.npmmirror.com`，然后执行 `dsh plugin --profile web add dsh-prw`。
3. **直链下载 tgz**：直接从国内镜像下载 [`https://registry.npmmirror.com/dsh-prw/-/dsh-prw-0.6.0.tgz`](https://registry.npmmirror.com/dsh-prw/-/dsh-prw-0.6.0.tgz)（离线时可先拷到目标机器）。
4. **DSH 桌面「插件」页**：按包名 `dsh-prw` 安装/更新（执行「更新」或刷新后重启 DSH；以 DSH 版本界面为准）。

镜像状态（2027-01-01 发布后口径，以镜像页面为准）：`https://registry.npmmirror.com/dsh-prw` 的 dist-tags 以镜像页面/`npm view dsh-prw dist-tags` 为准（0.6.0 发布后 `latest`/`beta` 应为 0.6.0）；0.6.0 tarball shasum 以 `npm view dsh-prw@0.6.0 dist.shasum` 或镜像页面为准（不在此写具体 shasum，待发布后记录）。上一版 0.5.1 的 tgz 仍为 `dsh-prw-0.5.1.tgz`，shasum 以 `npm view dsh-prw@0.5.1 dist.shasum` 为准（历史版本）。**0.6.0 已发布 npm latest 与 beta（2027-01-01）；未发布 GitHub release。**

安全提示：不要关闭 SSL 校验、不要改 hosts、不要安装来源不明的“加速工具”；只从 npmjs 或上述镜像获取包。安装或更新后**重启 DSH**，新建会话在模式选择器里选 **PRW** 或 **日常模式**（见上）。

> **版本（2027-01-01 更新）**：**dsh-prw 0.6.0 已发布 npm latest 与 beta（2027-01-01）**，`@latest` 直接得到 0.6.0，无需 `@beta`；**未发布 GitHub release**（仅代码推送至 GitHub main）。**0.5.1 为上一版历史**（已发布 npm latest 与 beta，2026-12-31）；**0.5.0（以及更早）是历史版本**；**0.3.0 是旧 latest 历史**；**旧 beta 0.4.0-preview.2** 仍是历史旧行为（记录见 CHANGELOG）；0.4.0-preview.3 从未发布（未发布历史快照，已并入 0.5.0）；旧 dsh-pjw@0.2.0 已 deprecated（Legacy-migrate-to-dsh-prw）。0.5.1 发布后文档更正只进 GitHub，不再 npm 发布（0.5.1 tarball 已定格；README/描述以 GitHub 最新为准）。

## 日常模式（daily-mode）

与 PRW 并列、独立的用户可选模式（preset id `daily-mode`，显示名「日常模式」，order 30）。用户**明确选择**该模式的新会话才运行；不按消息内容自动切换，不把 PRW 会话改造成日常，也不在日常里降级回 PRW。

- **适用**：安装/卸载/升级、配置、整理/删除文件、日常干活、总结/归纳、写文件、日常文书等单点事务。
- **它怎么做**：单一直接执行者——先查官方手册/帮助/本地文档/源码或配置（需要 DSH 事实时用 `dsh-doc`；日常操作指引是 `daily-mode` skill）→ 用最短可行步骤完成 → 实际验证（退出码、读回、测试、实际输出）→ 简明报告做了什么、验证结果与未尽事项。
- **不做什么**：不启用圆桌、`PLAN-FROZEN.md`、PRW/PM/Review/WH、Review 门、任务看门狗或 PRW 进度日志；不创建 `task.md`/`STATUS`/PRW 任务产物；不调用 `prw_delegate`；不挂 `prw-role-toolkit`、`prw_delegate`、`tool-subagent-control` 或任何 PRW 角色机制；不挂通用 subagent/workflow 派发工具。保留 DSH 普通 `schedule`/`goal` 工具，但不会把它们变成 PRW 看门狗（日常模式不设/不运行 300 秒巡检）。
- **PRW 技能隔离（R2）**：日常 preset 的 `tool-skill.excludedSkills` 按名排除 `multiagent-pipeline`、`prw-decision`、`review`（含用户目录/全局同名副本）；真实模型可见 catalog、`skill` 显式加载与 `/name` 用户手势均不注入三件套；保留 `dsh-doc` 等通用官方助手并新增 `daily-mode` 指引。PRW 的 catalog 不新增 `daily-mode`（PRW 的 `excludedSkills` 追加该名，保持改前可见集合一致）。
- **Host 自动拉起隔离（R1）**：`[PRW 自动拉起]` 超时续跑只服务 `prw-lead`（含其子代理）；`daily-mode` 与其他模式的超时不会收到该提示，PRW 既有自动拉起保持。
- **进度 UI 隔离（R3）**：日常会话的标题栏不渲染「PRW 进度」按钮；若从右栏手动打开该标签页，只显示中性提示「PRW 进度仅用于 PRW 模式。」，不显示任务日志/Review 规则/免费 PRW 等控件，也不请求 PRW 进度 API。PRW 会话（及未知/无投影会话）保持原按钮/侧栏。
- **安全确认（最低边界）**：不可逆操作、删除数据、覆盖有内容的文件、批量修改、管理员权限/UAC/2FA、付费/额度、对外发送/发布前，先向用户说明并取得明确确认；2FA/登录/验证码由用户本人完成，不索取/不代填/不绕过；不绕过权限、不泄露凭据。这是 persona/操作指引的**行为边界**，配合 DSH 原生审批/沙箱；**不是本插件强制的安全沙箱，也不声称真实模型 100% 遵从**。安全/权限/隐私/用户确认规则不因日常模式豁免。
- **全局 AGENTS 豁免**：`~/.dsh/AGENTS.md` 仅对活动模式为 `daily-mode` 的会话豁免本文件/skills 中的强制 PRW/先圆桌/PLAN-FROZEN/PM/Review/WH/看门狗/Review 门等流程条款；仅豁免流程，不豁免安全/权限/隐私/用户确认；其他模式（含 `prw-lead`）不受影响。`强制 PRW` 条首句有指向该豁免段的例外指针。
- **未实测边界**：隔离 `DSH_HOME` + 本地 mock LLM 的真实 DSH 运行证明 roster/prompt/tools/skill 目录/最小文件往返/超时正负/UI 条件分支；**真实 profile 上的真实模型对话、真实 GUI 视觉与真实模型对安全确认的遵从率没有保证**（能否实测以任务 `WH-REPORT.md`/`verify` 为准；未做即列未验证）。真实 profile 生效需由官方 `plugin_manager` 重载（或重启 DSH）。

## 边界

- 2 个并列用户 preset（唯一 PRW `prw-lead` + 独立日常 `daily-mode`）+ PRW 内部角色运行时 + 3 个 PRW 技能 + 1 个日常指引；Host 半体提供侧边栏进度/日志/反馈路由与仅 `prw-lead` 的超时自动拉起（无独立 UI 面板、无额外后台进程）；Client 半体注册侧边栏视图并仅对日常会话隐藏/中性化 PRW 进度；不含模型/API Key/额度；无运行时依赖、无安装脚本、无遥测、无网络请求。
- 提示词级治理，不是 OS 级安全沙箱；实际权限来自 DSH preset/工具配置。官方手册优先、隐私/凭据不泄露、未授权不付费/不可逆。
- 隔离 DSH 0.3.0-rc.4（独立 `DSH_HOME`）+ 本地 mock LLM 已实测生产 bundle：新会话角色装配、旧 `prw-lead` 根冷恢复、PM 子代理两进程冷恢复、嵌套等待 fast/timeout 续等、授权拒绝、5 注入点 fail-closed、`daily-mode` roster/prompt/tools/skill 隔离/最小文件往返/超时正负（`test/prw-single-entry-*.test.mjs`、`test/daily-mode-*.test.mjs`，证据在任务目录 `work/**`）。**未在真实 profile/Web UI 上做真实模型端到端验证**；真实模型对等待硬规则与安全确认的遵从率、真实 timeout 事件对 PRW 子代理的端到端自动拉起、office skill 激活后 `document_*` 在真实桌面的调用也未在真实模型上端到端实测（隔离 overlay 的 document 激活证据见 `PM-COMPLETION-REPORT.md`/`verify`）。
- 插件只包含以上 4 个技能（3 个 PRW + 1 个 daily-mode 指引），不携带旧版审查评分、旧版打回规则或历史复盘文档；daily 模式排除三个 PRW 流程技能。



## 上实机前校验（项目 001）

插件现在包含可离线执行的 preflight 校验器，可在上实机前检查 Review 五维评分与任务划分：

```sh
node --test test/*.test.mjs
node bin/prw-preflight.mjs review templates/review-L2.example.json
node bin/prw-preflight.mjs task-split templates/task-split.example.json
```

详见 `docs/PROJECT-001-PREFLIGHT.md`。未过这些确定性检查，不进实机。

## 实时侧边栏视图

重启/重新加载插件后，新建或打开一个会话，点击会话标题栏的 **「PRW 进度」** 按钮，右侧栏会出现进度标签页（每 5 秒自动刷新）：

- 项目下拉框（扫描当前工作区 `.dsh/tasks/*/status.json`）；
> **P2 口径（0.4.0-preview.3 首次实现后端+生产 UI，未发布 npm；已并入 0.5.0 发布，0.6.0 已发布于 npm latest/beta（2027-01-01），0.5.1 为上一版历史；已发布 0.4.0-preview.2 仍为旧行为，历史）**：免费 PRW 开关 `status.freePrw:true` 表示本次运行启用了免费策略（可能是 FREE_SILENT 或 DEGRADED 混合态），不等于全员免费/永久免费；旧 `status.freePrw:true` 无活动 plan 仅显示“旧 status.freePrw 标记·未生效（不产生活动计划，以当前免费状态为准）”；默认可能收费；仅 PM/Review/WH 新派发子代理适用，Lead 不写/不保证免费。生产 UI 显示开关五态+开启失败、逐角色实际/有效路由与来源、重新验证/取消/改选候选（真实 API）、Lead 只读实际路由；已发布 0.4.0-preview.2 的 UI 仍是禁用旧文案（历史）。
- **自定义 Review 规则**：右侧栏提供输入窗口，保存到任务目录 `REVIEW-RULES.md`；规则只能加严，不可覆盖/放宽 `PLAN-FROZEN.md`、验收判据、官方手册和安全红线。
- 当前阶段、百分比进度条、当前步骤/下一步、阻塞项；
- 任务块状态表；
- 最近项目日志，可筛选查看；
- “记一条项目日志”表单（角色、类型、内容、证据）。

Host 侧提供 `/api/prw-progress/tasks`、`/api/prw-progress/task?id=...`、`/api/prw-progress/log`、`/api/prw-progress/free-prw`，以及 0.6.0 新增的 `/api/prw-progress/peak` 与 `/api/prw-progress/handoff`（后端已就绪，生产 UI 尚未接入这两个控件）；Client 侧注册 `sidebar.right.pane.tab` 与 `conversation.session.header.actions`。状态保存到任务目录的 `status.json`，日志写入前经过敏感值脱敏。

## 用户反馈（本机生成 → GitHub Issues）

在「PRW 进度」侧边栏底部展开 **「反馈 / 遇到问题」**：

- 类型：Bug / 功能建议 / 使用问题 / 其他；填写标题、描述、复现步骤、预期结果、可选联系方式。
- 默认勾选附带：环境信息（插件/DSH 版本、Node、平台、User-Agent）、当前项目进度摘要、最近 20 条项目日志；都可取消勾选。
- **不附带**完整对话记录、其它任务或凭据原值；生成的 Markdown 会先脱敏。可展开预览。
- 点「生成反馈包」只保存到本机 `<workspace>/.dsh/feedback/feedback-YYYYMMDD-HHMMSS.md`，并显示「复制完整反馈内容」与「打开 GitHub 新建 Issue」。
- **不会自动上传或提交**；只有用户点击 GitHub 页面上的提交按钮才会公开。

公开反馈入口：[GitHub Issues](https://github.com/c27g58byzd-dev/prw/issues)（已配置 Bug / 功能建议模板）。敏感或安全反馈不要发公开 Issue：只保存本地包并走私密渠道。Host API：`POST /api/prw-progress/feedback`。

自动反馈（label `auto-feedback`）的每周只读复核、旧 issue 处置审批闸门与本地失败记录纳入统一流程的机制、CLI 用法和边界见 [docs/AUTO-FEEDBACK-LOOP.md](docs/AUTO-FEEDBACK-LOOP.md)。

## 项目进度与日志

每个任务目录可放 `status.json`（title / stage / percent / current / next / blocks / blockers / updated）和 append-only 的 `PROJECT-LOG.jsonl`（ts + actor + type + message + evidence/data；token/password 等敏感值自动脱敏）。

**`status.json` 与双语架构（用户 2026-12-31 23:58 更新；取代“展示字段直接写中文”旧规则）**：原始内表/内置数据一律英文 canonical（默认 6 席名称/角度/描述、stage 枚举、内置标签与错误信息）；英文界面直接读取原始英文，中文界面由转译层（`lib/prw-stage-labels.mjs`、`client.js` 的 `rt.seat.*` 等）生成中文。写 `status.json` 时 `stage` 用英文规范值（`Roundtable planning` / `Plan review` / `Implementation` / `Self-test` / `Artifact review` / `WH verification` / `Lead acceptance` / `Completed` / `Paused` / `Blocked` / `Failed` / `Unknown`）；旧英文 slug（如 `lead-acceptance` / `artifact-review` / `plan-review` / `implementing`）与旧中文 stage 作为别名兼容读取，但新写入以英文规范值为准。`title`/`current`/`next` 等自由文本不机翻，按写入原文显示（可写中文或英文）。见 `templates/status.example.json`（`stage`: `Implementation`）与 `skills/multiagent-pipeline/SKILL.md` §6。

```json
{
  "title": "0.6.0 文档与规则同步",
  "stage": "产物门审查",
  "percent": 75,
  "current": "文档、规则与测试已更新并自测通过",
  "next": "等待 Review 产物门结论",
  "updated": "2026-12-31T20:30:00+08:00"
}
```

CLI：

```sh
node bin/prw-progress.mjs show <task-dir>
node bin/prw-progress.mjs log <task-dir> --actor Lead --type stage --message "stage done" --evidence "RESULT.md"
node bin/prw-progress.mjs analyze <task-dir>
node bin/prw-progress.mjs render <task-dir>   # 生成可读的 PROGRESS.html
```

## 免费模型识别与 ≥100B 门槛

`lib/prw-free-models.mjs` / `bin/prw-free-models.mjs` 只根据**当前目录快照**判断，不联网：

- 覆盖已配置的 OpenRouter、Vercel AI Gateway、OpenCode Go、**NVIDIA Free Endpoint**（不能只扫一个 provider 就宣称没有免费模型）；
- **免费**：OpenRouter / Vercel / OpenCode Go = 输入价和输出价都严格为 0；NVIDIA `/v1/models` 无价格字段，以 `https://build.nvidia.com/models` 明确标出的 **`Free Endpoint`** 为准（当前 28 个；普通可下载≠免费端点）；名字带 `free` 不算证据，价格缺失且无 provider 免费声明不算免费；
- 只取可用的通用文字聊天候选；音乐/embedding/decision/只输出 tool-call 的专用模型、路由别名不选；
- **≥100B 按总参数**（MoE 总参数；激活参数不能冒充总参数）；参数证据取目录描述、canonical id 或 Hugging Face safetensors total；无证据（`null`）不选；
- 静态通过只是候选，派发前必须对候选实测；`429`、`404`、`400`（隐私开关拒绝）等都记 `blocked`，不能自动选。

```sh
node bin/prw-free-models.mjs <snapshot-dir> [--bench <probe.json>] [--ledger <ledger.json>]
# snapshot-dir 内含 catalog-openrouter.json / catalog-vercel-ai-gateway.json / catalog-opencode-go.json / catalog-nvidia.json
# 以及可选的 parameter-evidence.json、nvidia-free-endpoints.json（Free Endpoint 列表）；输出 free-models-report.json
# 若目录有 model-capability-bench.json 或传 --bench，还会输出 model-capability-ledger.json
```

**评分已固化进检测脚本**：`lib/prw-model-capability.mjs` 复用 `lib/prw-review.mjs` 的五维权重与 `evaluateReview`，不再另抄一套权重。四题探针的锚定：

- 方向 = 50 + 25×正确推理题数（2 题）；
- 可行性 = 50 + 25×通过 JSON 格式与工具调用题数（2 题）；
- 工程 = 100 − 耗时惩罚（成功任务中位 >5s−10、>30s−10、>90s−15）− 每次失败/超时 25（下限 0）；
- 风险成本 = 默认 70（隐私/保留条款未全核实）；有明确 contributor 训练条款的 Vercel Beam = 60；可由 `riskCostOverrides` 覆盖；
- 交付 = 完全按要求格式完成的任务数 ×25（4 题）；
- 总分 = Σ(分×权重%)，同时给出 L2≥85 / L3≥90、方向/可行性≥75 的参考判定。成功任务少于 3 个的模型写 `BLOCKED` 不评分；静态 ≥100B 但没进探针的候选也列入 `blocked`。

这是初评/能力账本，不是 PRW Review 的 PASS 结论；使用前仍需真实角色试用复评。

2026-12-26 自测（这些快照）：静态 ≥100B 候选 12 个（原 6 + NVIDIA 6）；真实 smoke 返回 `PRW_FREE_OK` 的有 5 个：
OpenRouter `prime-intellect/intellect-4:free`（284.33B）、OpenRouter `nvidia/nemotron-3.5-super-vl:free`（124.45B）、
Vercel AI Gateway `reflection/beam-contributor`（501.27B）、
NVIDIA `nvidia/nemotron-3.5-super-vl-120b-a12b`（124.45B）、NVIDIA `z-ai/glm-5.3-flash`（321.32B，约 70 秒）。
OpenRouter 两个与 Vercel Beam、NVIDIA `z-ai/glm-5.3-flash` 已在当前 profile 的 subagent allowedModels；NVIDIA super-vl 原已在列表。
同时从 allowedModels 移除了未知大小的 Iceman、已非免费/失效的 SubQ `-free`、以及 30B 的 Lightning free（保留该模型自身配置，仅不允许子代理自动选）。
`z-ai/glm-5.3:free` 静态 753.33B 但两次 429，`openrouter` `nvidia/nemotron-3-ultra-550b-a55b:free` 404，
`opencode-go/beam-contributor` 400（训练数据隐私开关未开），均不能自动选。
NVIDIA 其余：`minimaxai/minimax-m3.1-flash`（220.49B）和 `moonshotai/kimi-k3.1-pro`（2.78T）180 秒超时；
`nvidia/nemotron-3-ultra-550b-a55b`（560.52B）404；`stepfun-ai/step-5-preview`（604.34B）和 `thinkingmachines/inkling-2-small`（594.05B）150 秒超时，均暂 blocked。

## 本轮失败自动拉起

本轮运行失败（包括 `request timed out`、中断退出）不是硬停：Lead/监控线应在当前会话**立即重试并从已记录的中断点恢复**，不等用户点「继续」，也不等下一次 300 秒看门狗巡检。先短冷却同参数重试一次；仍失败则按已授权换模型或重开角色；每次写 `issue` / `decision` 项目日志。看门狗是保底，不是恢复的触发前置条件。只有外部硬停或多次重试仍不可恢复才 `BLOCKED`。

Host 插件已落代码：监听 `agent/error`，判定 timeout 类错误后等待当前 activity 到 `agent.whenIdle()`，立即 `agent.followup()` 注入 `[PRW 自动拉起]` 续跑消息（source `prw-auto-resume`）；每个 agent 10 分钟内最多自动拉起 3 次，防止坏 provider 无限循环。**仅活动 preset 为 `prw-lead` 的 Agent（根或其子代理）触发**；`daily-mode` 与其他模式超时被忽略、不注入该提示、不消耗 PRW 限流计数（R1）。单元测试覆盖超时判定、限流、preset 过滤正负对照；真实隔离超时正负对照的证据见任务 `work/evidence/isolated/timeout-*/assertions.json`（能否实测以报告为准）。

## 许可证

**MIT + No Capture License (MITNC-1.1)**，见 [LICENSE](LICENSE)（版权署名 `James and PRW contributors`）。

说明：MITNC-1.1 主体沿用 MIT 的使用、修改、分发与商用许可，但排除对公共知识设置不对称研究限制/ VIP 门槛的受控集团（详见 LICENSE Section 2）；它是**源码可用（source-available）许可，不是 OSI 批准的开源许可证**。已发布的历史版本（npm `dsh-prw@0.4.0-preview.2` 及更早）仍按当时随包附带的 MIT 许可分发；从本仓库当前版本起的新版本采用 MITNC-1.1。本许可不是法律建议，正式商用/分发前建议咨询专业人士。

---

## 2026-12-27 单入口与内部角色运行时（历史口径；0.6.0 现状见顶部）

- 用户只看到一个 PRW 模式：唯一 PRW 全局 DSH preset `prw-lead`（显示名 **PRW**）；另有并列独立、非 PRW 的 `daily-mode`（日常模式）。`prw-pm`/`prw-review`/`prw-wh` 不再是 DSH preset，也不在名册/模式列表。
- PM / Review / WH 是 PRW 内部角色（`lib/prw-roles/*.mjs` → `lib/prw-role-table.mjs`）。Host 侧 `prw_delegate({role, task, label?})` 按角色树授权（`lead→pm`；`pm→review|wh`；review/wh 为叶子不可再派；未知/越级/自派/冒用创建 child 前拒绝），先耐久登记 `childId→role`（`$DSH_HOME/prw/role-identities.json`，默认值；可用 `PRW_ROLE_STORE` 覆盖）并用预保留 `childId` 调 DSH `ctx.subagents.startActivation({provider:'spawn', delivery:'parent'})`，**不传 agentPreset**；子代理仍是 DSH 托管本地可续子代理（child Agent+Session、catalog、容量、消息、冷恢复）。
- 运行期 `agent/created`（新建与冷恢复共用、串行、首步前）按 Agent 自己的持久角色记录装配：`agent.ctx.systemPrompt.section` 叠加 `prw-role` 段 + `agent.ctx.tools.restrict({allow})` 收窄继承工具；装配失败抛错使创建/恢复失败（fail-closed），不会以完整工具集起跑。未知/缺失身份的子代理 fail-closed。
- 单 preset 继承面=旧四角色工具**真并集**（补旧 Lead 缺的 `tool-document`，保留 `tool-subagent-control`：`wait_agent/list_agents/send_message` 可用，`interrupt_agent` 仅在宿主开启 `interrupt` 时提供（当前配置 `interrupt:false`，**当前不提供**，运行时审计 `droppedUnknown` 含它）；旧 `subagent`/`agent_preset` 由 `prw_delegate` 取代）。**N1 机制证据**：`tool-document` 是 per-Agent provider，`document_*` 在 office skill 激活/历史声明后才出现；运行时用 DSH `tools.restrict({allow})` 的继承面校验预置入 allow（`providerGated`，生产实测 PM：`web_search` + `document_convert/recalculate/render`；`web_fetch` 在首轮可见面），不会因首轮不可见而判缺；必需工具确缺则 fail-closed。**未端到端实测**：没有实际加载 office skill 后再请求确认 `document_*` 出现在 PM/Review/WH 的 schema 或被调用；当前证据是 DSH `restrict` 接受其继承注册与 DSH 源码机制，不称“激活后已实测可用”。
- 工具掩码只保证被掩继承工具 schema/条目不可见、直接调用派发前被拒；scope 自身注册/inclusion、独立提示文本/skill 目录、PTC `run_code` 不在承诺内（PRW 单 preset 默认 native 根）；是角色约束，不是安全沙箱。
- **等待/通知**：中间角色（Lead 对 PM、PM 对 Review/WH）在所需结果到齐前必须保持至少一个在途 `wait_agent`；一次返回（超时/无关输入）≠完成，未到齐须续等，不得派完即结束轮次。`parent` 完成通知只在结算时直接父在线、fiber ACTIVE、同树且未进入 closing 时有 DSH 投递路径；离线/已释放/非同树/closing 不保证、无升级/重试/补发。U9 实测=真实 DSH 0.3.0-rc.4 运行时+隔离脚本化 mock 模型（正向 fast/timeout 续等、负向不等待丢失对照）；它不是任意模型遵从率证明，也不构成通知必达，本版本未实现 (b) 持久中继。
- **升级/兼容**：任何日志记录过 `prw-pm`/`prw-review`/`prw-wh` 的会话（含历史手动选的根会话）不可再冷恢复；旧 `prw-lead` 根可恢复；旧日志只读保留。详见 `docs/MIGRATION-SINGLE-ENTRY.md`。
- 测试：原 40 测试保持通过；新增 `test/prw-role-schema.test.mjs`、`test/prw-roles.test.mjs`、`test/prw-role-identity.test.mjs`、`test/prw-delegate-policy.test.mjs`、`test/prw-role-assembly.test.mjs`、`test/prw-role-runtime.test.mjs`、`test/prw-delegate-tool.test.mjs`、`test/prw-host-wiring.test.mjs` 与 `test/prw-single-entry-{lifecycle,enforcement,negative,compat,nested-wait}.test.mjs`（后五组在隔离 `DSH_HOME` 启动桌面自带 dsh CLI + 本地 mock LLM 实测生产 bundle；原始证据见任务目录 `work/regression/**`，旧任务证据不再被写入）。另新增 `test/daily-mode-{static,r1,ui,isolated,timeout}.test.mjs` 与 `test/fixtures/daily-mode/lifecycle/harness.mjs`（静态/单元/UI 条件/隔离运行/超时正负；证据见任务 `work/evidence/**`）。未在真实 profile/Web UI 上以真实模型切换验证（真实重载只由 WH 在产物门 PASS 后用官方 `plugin_manager set_bundle`，结果见任务 `WH-REPORT.md`/`verify/**`）；侧边栏 6 条路由/自动拉起保留既有测试。


## 包名与仓库变更（2026-12-28）

- 当前 npm 包 / DSH 插件 ID：`dsh-prw`；GitHub 仓库：`c27g58byzd-dev/prw`（用户 c27 账号下的 new public repo；旧 `dsh-pjw` 仓库名/地址仅作历史，不再作为安装或反馈目标）。
- 旧 npm 已发布包 `dsh-pjw`（0.2.0，2026-12-26）只作为历史说明保留；**新安装、升级来源、反馈上传目标都不再使用 dsh-pjw**。本地工作目录暂可仍名为 `dsh-pjw`（不参与包身份）。
- 插件数据目录 `$DSH_HOME/prw/`、preset id（`prw-lead` / `daily-mode`）、显示名 PRW 不变；显示偏好 localStorage 键改为 `dsh-prw.ui-prefs.v1`（旧偏好回默认）。
- 条款版本升至 `2026-12-28.2`（seed 改为 dsh-prw-terms），hash 变化使旧 consent 记录变为 outdated：**重启加载新插件后需要重新阅读并同意**（本机 `$DSH_HOME/prw/consent.json` 路径不变但版本/hash 已更新）。

## 免责声明与使用条款（草案）

> 与 `lib/prw-terms.mjs` 同源；条款版本 2026-12-28.2，SHA-256 `442b10e33f4148e7f5d2a22b7ec0da7cc238ea8e118b5187a8e4256b1755a3a2`。首次使用/版本变化须在侧边栏通过同意门（主动勾选 + 点击同意）；不同意则插件功能停用；记录为本机 `$DSH_HOME/prw/consent.json`（version/hash/acceptedAt）。

- 1. 开发辅助工具：本插件/项目为开发辅助工具，按“现状（as is）”提供，不保证生成内容的准确性、完整性、适用性、结果或任何收益，也不构成法律、金融、投资、税务、医疗等专业建议。
- 2. 禁止违法用途：不得使用本工具开发、协助或运营违法项目，包括但不限于诈骗、非法集资、洗钱、赌博、恶意软件，以及未取得许可的金融、支付、信贷、证券、保险等受监管业务；发现相关需求应立即停止使用与协助。
- 3. 用户自行负责：用户对使用本工具形成的方案、代码、部署、交易和运营结果自行负责，包括金融/投资亏损、数据或利润损失、第三方索赔等。措辞不排除法律不得排除的责任（如故意、重大过失等），也不为违法用途兜底。
- 4. 持牌专业审查：金融、投资等高风险或受监管业务，须自行取得相应许可并咨询持牌专业人士，由用户自行承担合规责任。
- 5. 非法律意见：以上为产品提示与使用条款草案，不替代律师审阅；正式发布前须由专业人士专业审阅，并按适用法律允许的责任范围为限。

以上为产品提示与使用条款草案，不是法律意见；正式发布前建议专业审阅。
