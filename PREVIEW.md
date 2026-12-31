# dsh-prw 0.5.1 — 发布说明（已发布于 npm latest 与 beta，2026-12-31）

> **发布状态（2026-12-31 更新）**：**dsh-prw 0.5.1 已发布于 npm latest 与 beta**（2026-12-31 发布；现在 `npm i -g dsh-prw@latest`、`@beta` 或直接 `dsh plugin --profile web add dsh-prw` 都得到 0.5.1，**无需 `@beta`**；`@latest` 与 `@beta` 均指向 0.5.1，latest 也指向 0.5.1）。**0.5.0 上一版**（2026-12-30 发布 beta；2026-12-31 latest 曾指向 0.5.0，现指向 0.5.1）；**0.3.0 是旧 latest 历史**；**旧 beta 0.4.0-preview.2** 仍是历史旧行为（免费 PRW 开关禁用/旧文案）；**0.4.0-preview.3 从未发布 npm**，是已并入 0.5.0 的历史预览快照（记录见 CHANGELOG）。

## 已包含（0.5.1，已发布 npm latest 与 beta）

相对 0.5.0 的增量：

- **大白话简介/插件市场描述替换（去术语墙）**：中英文 locale `meta.title`/`meta.description` 与 `package.json` description 已同步（候选 A），突出“把关流程 + 日常模式”，不再堆砌圆桌/PM/Review/WH 等架构术语。
- **无代理/国内镜像安装与 latest/beta 说明**：README「安装与开始」已同步（DSH `^0.4.0-rc.1`、Node≥20、`dsh plugin --profile web add dsh-prw`、npmmirror 环境变量/`~/.npmrc`、直链 tgz、shasum 以 `npm view dsh-prw@0.5.1 dist.shasum` 为准，与 npmjs 相同）；latest/beta 均指向 0.5.x，不需要 `@beta`。
- **英文 stage 中文可读化修复**：修复含 em dash 等排版符号的英文 stage 的中文可读化（`61143ab`）。
- **发布后文档更正**：0.5.0 tarball 已定格，0.5.1 为最新；README/PREVIEW/CHANGELOG/locale 已以 GitHub 最新为准，不再 npm 重发 0.5.0。

0.5.0 包含的功能已全部延续（默认 6 固定席、自定义席、圆桌/成本席/免费 PRW/付费兜底（可能收费）/JSON 兼容/展示兼容/中文可读化/MITNC-1.1），详见 CHANGELOG「0.5.0」条目。

**0.5.0 引入、0.5.1 沿用（未验证项同样沿用）**：

- **圆桌规划**：主持人 Lead（不占席、不替代方案席起草）；默认 6 固定席（方案席/安全/用户视角/质疑席/任务划分席/成本，成本席做最小可实现动作审查）+ 自定义席（增删停下一轮生效；开轮快照 `current.seats`、`roundtable/seats.json`、`roundtable/ROUNDTABLE.json`、`/api/prw-progress/roundtable-seats`，侧栏「圆桌」页签 `roundtable-seats`）。真实含自定义席的圆桌执行未端到端验证。
- **免费 PRW 与付费兜底**：`OFF/DETECTING_FULL/FREE_SILENT/DEGRADED_FAST_WATCH/VERIFYING_RECOVERY`；开启时一次完整检测，`FREE_SILENT` 零扫描零定时，仅降级每 `300s` 快检（candidate/negative/unknown，不授 verified、不替换手动 pin）；仅本次运行、重启回 OFF；`Lead 不写/不保证免费`；provider 静默转收费是固有限制；不宣称全员免费/永久免费。**付费兜底（可能收费）**：单条路由、首次快照后不自动改、仅显式设置可改、失败停报不链式、不冒充免费。
- **条款与许可**：terms `2026-12-28.2`、hash `442b10e3…a3a2` 未变；**MITNC-1.1** 为源码可用（非 OSI 开源，历史版本 MIT）。未验证：真实付费模型调用、真实含自定义席圆桌、真实模型全链路。

## 升级 / 回退

- **安装 / 升级（已发布 npm latest 与 beta；2026-12-31 更新）**：标准安装 `dsh plugin --profile web add dsh-prw` 直接解析 latest → 0.5.1（`npm i -g dsh-prw`、`@latest`、`@beta` 现在也都是 0.5.1，**无需 `@beta`**）；DSH 桌面「插件」页按包名 `dsh-prw` 安装/更新（执行「更新」或刷新后重启 DSH；以 DSH 版本界面为准）。**无代理 / 中国大陆网络**：可临时设 `NPM_CONFIG_REGISTRY=https://registry.npmmirror.com`（PowerShell：`$env:NPM_CONFIG_REGISTRY = 'https://registry.npmmirror.com'`）后执行 `dsh plugin --profile web add dsh-prw`，或把 `registry=https://registry.npmmirror.com` 写入该机 `~/.npmrc`，或直链下载 `https://registry.npmmirror.com/dsh-prw/-/dsh-prw-0.5.1.tgz`。国内镜像已同步 latest=0.5.1、beta=0.5.1，0.5.1 tarball shasum 以 `npm view dsh-prw@0.5.1 dist.shasum` 或镜像页面为准。不要关闭 SSL 校验、改 hosts 或安装来源不明的工具。**发布后文档更正（2c9d79f、61143ab 等）只进 GitHub，不再 npm 发布**：npm 上的 0.5.0 tarball 已定格，包内 README/PREVIEW/CHANGELOG 仍为发布时的状态说明；README/描述以 GitHub 最新为准。
- **回退**：需要回退时用回已发布 `dsh-prw@0.5.0` 或更早包即可（显式指定 `dsh-prw@0.5.0` 或 `dsh-prw@0.3.0`；注意现在 `@latest` 是 0.5.1，不再指向 0.5.0）；0.5.1 新增的文档说明仅在 GitHub，包内 tarball 已定格；回退不删除任务数据。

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
