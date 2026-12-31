# dsh-prw 0.5.0 — 发布说明（已发布于 npm latest 与 beta，2026-12-31 更新）

> **发布状态（2026-12-31 更新）**：**dsh-prw 0.5.0 已发布于 npm latest 与 beta**（2026-12-30 首发布 beta；2026-12-31 latest 也指向 0.5.0；现在 `npm i -g dsh-prw@latest`、`@beta` 或直接 `dsh plugin --profile web add dsh-prw` 都得到 0.5.0，**无需 `@beta`**）。**0.3.0 是旧 latest 历史**（0.5.0 之前 latest 指向它）；**旧 beta 0.4.0-preview.2** 仍是历史旧行为（免费 PRW 开关禁用/旧文案）；**0.4.0-preview.3 从未发布 npm**，是已并入 0.5.0 的历史预览快照（记录见 CHANGELOG）；[历史] 0.4.0-preview.1 发布记录见 CHANGELOG。

## 已包含（0.5.0，已发布 npm latest 与 beta）

- **圆桌规划 + 成本席（已并入 0.5.0）**：Lead 主持（主持人 Lead，不占席、不替代方案席起草、不负责挑错）；默认 6 固定席（方案席/安全/用户视角/质疑席/任务划分席/成本）+ 任务级自定义席（名称≤30 / 角度≤80 / 可选提示词≤600；新增/停用/移除，自定义席排在成本席之前，增删下一轮生效，开轮快照 `current.seats`/`frozenRounds[].participants`）；各席只从本席视角发言；**成本席最小可实现动作审查**与硬门槛冻结（质疑席无新成立异议 + `costQuestionsClosed=true` + `minimalEvidenceComplete=true`）；记录种类 `proposal/objection/response/revision/note/cost_question/cost_response/minimal_evidence`；侧边栏第 2 个「圆桌」页签显示真实配置/本轮快照/记录/冻结记录（无记录显示「尚无圆桌记录（待命）」）；持久化 `roundtable/seats.json`（原子写、损坏 fail-safe、写动作 409 不覆盖）与 Lead 写的 `roundtable/ROUNDTABLE.json`；`GET/POST /api/prw-progress/roundtable-seats`（live PRW 根可写、子会话只读、daily/非 PRW/未知 403、额外 scope 字段忽略、同意门）。
- **JSON 宽容读取**：`lib/prw-json-compat.mjs` 容忍 UTF-8 BOM/CRLF/首尾空白（错误只报行列，不回显原文）；任务进度、圆桌席位、付费兜底、自动推进、免费 PRW、consent、留言板、证据、角色身份、自动反馈状态、免费检测配置/响应等共享读取器同步兼容；旧 schema/坏字段不丢任务；`GET /task` 对畸形 status/plan 返回 `warnings`/`degraded` 诊断（不伪造进度）。
- **展示兼容（只读）**：`lib/prw-display-compat.mjs` 归一 status 字段、字符串/对象 `blocks` 不丢、旧 `execution-plan` 节点归一、无 plan 不派生假进度、双口径百分比（status 与 plan）并列警示、不改任务文件；`GET /task` 附 `executionView`；生产 UI 按 kind 渲染兼容视图、诊断折叠、⚠ 标记、完成提醒 100% 核对；不重写任务数据。
- **付费兜底（可能收费）**：单条保存路由（`$DSH_HOME/prw/paid-fallback.json`，无凭据）；首次真正需要时快照 Lead 当前路由，之后绝不自动改（已有文件含损坏不覆盖，仅用户显式 `POST /api/prw-progress/models {action:"set-paid-fallback", route}` 可改，仅 live PRW 根 + 实时 allowedModels 校验）；免费 PRW 开启且手动 pin/已验证免费都不可用时用于新派发；失败停报、不链式换付费、不冒充免费（`paid:true/paidFallback:true`，文案“付费兜底（可能收费）”）；不写 verifiedRoutes；手动 pin 优先；免费复验通过后新派发回切免费；`GET /models` 返回 `paidFallback`；GET/子会话/OFF 不写盘；日志事件 `paid_fallback_dispatch`/`paid_fallback_enabled`/`paid_fallback_failed`/`free_route_failed`（脱敏）。
- **侧边栏生产 UI 增量**：展示兼容视图、付费兜底设置卡（实时保存/读取/校验）、刷新条（1s ticker 每 5 tick 轮询 + 失败/过期/visibilitychange）、设置页长说明折叠；中文可读化（英文 stage/current/next 给中文提示，原文默认折叠 `<details>`，对象型 `blockers` 不丢，未知英文 stage 占位，混合中文不误判）；React #31 空白修复（run-record 对象 detail 等动态 child 归一为字符串）。**真实桌面 GUI 重载/目视由用户/Lead 确认**。
- **模型目录动态扫描**：免费检测遍历 profile 中**所有已配置 provider**（`llm-pi-ai.config.providers`；不再只认固定 4 个）；已知 provider 保留默认端点/配置 baseURL 覆盖；通用 provider 仅显式零价价格字段（`pricing.prompt/completion`、`pricing.input/output`、`cost.text.input/output` 两侧严格 0）+ 明确工具证据 + 排除非聊天类型，缺失/非法 fail-closed；每个已配置 provider 都出现在结果；严格价格解析拒绝 bool/空数组/空白；NVIDIA 仍以 `Free Endpoint` 徽章为证据。本机 profile 的 `allowedModels` 已补入当前默认路由 `vercel-ai-gateway/deepseek/deepseek-v4.1-flash`（配置侧变更，需重载生效，非仓库代码）。
- **许可证**：当前仓库/0.5.0 采用 **MIT + No Capture License (MITNC-1.1)**（SPDX `LicenseRef-MITNC-1.1`；源码可用、非 OSI 批准的开源许可；`package.json` license 为 `SEE LICENSE IN LICENSE`；版权署名 `James and PRW contributors`；MITNC-1.1 §2 排除对实施不对称 AI 研究限制/VIP 门槛的受控集团）。已发布历史版本（0.4.0-preview.2 及更早）仍按随包附带的 MIT 许可；本说明不构成法律意见。
- **既有能力延续**：唯一 PRW 用户入口 `prw-lead` + 内部角色 PM/Review/WH 运行时、`prw_delegate`、独立日常模式 `daily-mode`、300s 看门狗/超时自动拉起、免费 PRW P2（开启一次完整检测；FREE_SILENT 零扫描零定时；仅 DEGRADED 每 300s 快检 candidate/negative/unknown，不授 verified、不替换手动 pin；仅本次运行；Lead 不写/不保证免费；不宣称全员免费/永久免费）。

## 限制与未验证

- **真实桌面 GUI 重载/目视未由本版本验证**：0.5.0 的 UI 增量（展示兼容/付费兜底/刷新条/设置折叠/中文可读化/React 修复）以 Node 假 React/stateful 测试与真实隔离 DSH+mock LLM 验证为主；真实桌面需重启/重载插件后由用户/Lead 确认。
- **真实付费模型未调用**：付费兜底只以单元/主机/隔离生命周期测试验证；未做真实付费调用验证、无额度消耗承诺。
- **真实 Lead 含自定义席的圆桌执行（真实模型会话）未端到端验证**；等待硬规则/安全确认的真实模型遵从率未实测。
- **FREE_SILENT 下 provider 静默转收费是固有限制**：快检不是计费监控；默认可能收费；不承诺免费/长期免费。付费兜底可能收费，需用户授权相应付费档/预算。
- **未实现（不属 0.5.0，仅路线图/待办）**：上下文耗尽自动搬家（跨上下文自动迁移/续跑）；日常模式自动推进（daily-mode 不运行 PRW 看门狗/自动推进）；`progress-table` 钩子（仓库无该钩子）；`execution-plan` 模块为 PM-24 未跟踪占位文件（未提交、未纳入 0.5.0）。
- **文档待同步**：`docs/ARCHITECTURE.md/.html`、`docs/ONE-PAGE.md/.html`、`docs/SIDEBAR-V2.md` 及 skills/角色 prompt/cordis/全局规则仍保留 0.4.0-preview.3 历史口径，未在本轮同步到 0.5.0（本次只做最小可发布文档集）。

## 升级 / 回退

- **安装 / 升级（已发布 npm latest 与 beta；2026-12-31 更新）**：标准安装 `dsh plugin --profile web add dsh-prw` 直接解析 latest → 0.5.0（`npm i -g dsh-prw`、`@latest`、`@beta` 现在也都是 0.5.0，**无需 `@beta`**）；DSH 桌面「插件」页按包名 `dsh-prw` 安装/更新（执行「更新」或刷新后重启 DSH；以 DSH 版本界面为准）。**无代理 / 中国大陆网络**：可临时设 `NPM_CONFIG_REGISTRY=https://registry.npmmirror.com`（PowerShell：`$env:NPM_CONFIG_REGISTRY = 'https://registry.npmmirror.com'`）后执行 `dsh plugin --profile web add dsh-prw`，或把 `registry=https://registry.npmmirror.com` 写入该机 `~/.npmrc`，或直链下载 `https://registry.npmmirror.com/dsh-prw/-/dsh-prw-0.5.0.tgz`。国内镜像已同步 latest=0.5.0、beta=0.5.0，0.5.0 tarball shasum `b0bc288dc727981d3f568e61e3444f26dac68413` 与 npmjs 相同。不要关闭 SSL 校验、改 hosts 或安装来源不明的工具。**发布后文档更正（2c9d79f、61143ab 等）只进 GitHub，不再 npm 发布**：npm 上的 0.5.0 tarball 已定格，包内 README/PREVIEW/CHANGELOG 仍为发布时的状态说明；README/描述以 GitHub 最新为准。
- **升级**：从 0.4.0-preview.2 或 0.3.0 升级到 0.5.0 后需重启 DSH（或官方 `plugin_manager` 重载）使插件生效；数据目录 `$DSH_HOME/prw/`、任务文件（`.dsh/tasks/**`）、本地显示偏好键 `dsh-prw.ui-prefs.v1` 保持兼容；新增读取为宽容读取，不要求重写历史任务数据。
- **回退**：需要回退时用回已发布 0.4.0-preview.2 或 0.3.0 包即可（显式指定 `dsh-prw@0.4.0-preview.2` 或 `dsh-prw@0.3.0`；注意现在 `@latest` 是 0.5.0，不再指向 0.3.0）；0.5.0 新增的 `$DSH_HOME/prw/paid-fallback.json` 仅为单条路由记录（无凭据），旧版忽略未知文件；`paid-fallback.json` 仅首次真正需要或用户显式设置时创建，GET/子会话/关闭态不写盘；旧版不会读取 0.5.0 新增字段（保持原 schema 写入）；回退不删除任务数据。
- **条款/同意**：terms 版本 `2026-12-28.2`、hash `442b10e3…a3a2` 不变，无需重新同意；数据目录路径不变；同意记录仍为本机 `$DSH_HOME/prw/consent.json`（version/hash/acceptedAt）。

## 合规口径

- 本插件为开发辅助工具，按“现状（as is）”提供，不保证结果或收益，不构成法律、金融、投资、税务、医疗等专业建议；禁止用于违法项目或未取得许可的受监管业务；用户对方案/代码/部署/交易/运营结果自行负责（不排除法律不得排除的责任）；受监管/高风险业务须持牌专业人士；条款为草案、非法律意见，发布前建议专业审阅。
- 免费 PRW / 付费兜底：不宣称全员免费/永久免费/绝不转收费；默认（未开启免费 PRW）不等于免费、可能收费；免费失败/无已验证免费时的付费兜底可能收费，需用户已授权相应付费档/预算；不冒充免费、不静默切换、不链式换付费模型。
- 许可证：MITNC-1.1 为源码可用（source-available）许可，不是 OSI 批准的开源许可证；已发布历史版本仍为 MIT；不是法律建议，正式商用/分发前建议咨询专业人士。

## 历史：0.4.0-preview.3（未发布预览快照，已并入 0.5.0）

- 该预览首次落地并已并入 0.5.0：**P2 免费 PRW 后端 + 生产 UI**（OFF/DETECTING_FULL/FREE_SILENT/DEGRADED_FAST_WATCH/VERIFYING_RECOVERY/开启失败；逐角色实际/有效路由；重新验证/取消/改选候选；`GET/POST /api/prw-progress/free-prw`、`/models`；状态机/检测/300s 快检/路由观测）；**圆桌席位生产化**（6 固定席+自定义席+成本席审查+硬门槛冻结）；规则文本当前状态同步（当时口径：0.4.0-preview.3 未发布 npm；已发布 0.4.0-preview.2 仍为旧行为）。**0.4.0-preview.3 从未发布 npm，不再作为独立版本发布**；其内容与后续增量一起进入 0.5.0。
- 当时未验证：真实桌面 GUI 重载、含自定义席的真实 Lead 圆桌执行（真实模型会话）未端到端验证；生产 UI 未做 headless CDP。

## 历史：0.4.0-preview.2（已发布 beta，旧行为）

- 已发布 0.4.0-preview.2 含：设置页精简（3 个真开关；预览版免费 PRW 开关禁用/旧文案）、模型选择（仅手动/默认，Lead 只读）、留言板底部 QQ 用户群社区卡片（群号 799310080）、运行记录/静默看门狗、产出与检查四组折叠。
- 0.4.0-preview.2 免费 PRW 为旧行为：`POST /free-prw enabled:true` 返回 `free_detector_unavailable`；无在线检测/300s 快检/自动分配/真实路由观测/重新验证；旧 `status.freePrw:true` 显示“旧版标记·未生效”。这些在 0.4.0-preview.3 才实现（已并入 0.5.0）。

## 历史：0.4.0-preview.1（已发布 beta）

- 设置页精简、模型手动选择（仅手动/默认，Lead 只读）、看门狗/运行记录 v2.1（`watchdog-log.jsonl`、run-record）、产出与检查分组；免费 PRW 在该预览未启用（`free_detector_unavailable`），P2 后续才实现；已发布到 npm beta（记录见 CHANGELOG）。
