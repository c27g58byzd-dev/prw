# 免费 PRW 动态插件 provider 扫描（OFM 等）

- 状态：0.6.0 开发中（未发布 npm）；实现已落地工作树，自动化测试与只读本机评估通过，**尚未在真实 DSH 桌面富上下文里跑过真实 OFM smoke**（原因见下）。
- 适用范围：免费 PRW 的 provider 发现/免费证据/筛选链；不改变静态 4 家严格价格 0 与 NVIDIA Free Endpoint 规则。
- 相关代码：`lib/prw-free-dynamic.mjs`（新增）、`lib/prw-free-detector.mjs`、`lib/prw-free-prw.mjs`、`index.js`、`lib/prw-free-ofm-parameter-evidence.json`；测试 `test/prw-free-dynamic-ofm.test.mjs`。
- 用户授权（2027-01-01）：“可以，按之前的规则，筛选后加入，以后免费prw也要增加扫描类似ofm这类插件，不然浪费好多钱”。规则依据：`PLAN-FROZEN.md`（本任务）。

## 1. 动态 provider 发现（通用，不写死 OFM）

- Host 通过 DSH `ctx.llm` **只读**发现运行时注册的 provider：`listProviders()`，再对每个 provider `listModels(provider)`；不修改 provider、不发送任何推理请求。模型字段只保留 `provider/id/name/description/inputModalities/badge`（不保留凭据/额外字段）。
- `index.js` 每次检测时通过 `getDynamicProviderEnv({staticEnv})` 调用 `createDynamicProviderResolver.resolve()`，**每次现查**（不设跨调用缓存），并与静态 profile `llm-pi-ai.config.providers` 合并去重：同 provider id 保留静态 `cfg/credential`，动态发现只补充模型元数据；动态独有的 provider 以 `cfg:{dynamic:true}`、空 credential 进入检测。
- 刷新语义沿用 `f9c32dd`：enable（含再次 enable）、startRevalidate/revalidate、降级 300s 快检每次都重新读取静态与动态来源，因此之后新注册的插件/provider/模型会被发现；不存在需要失效的缓存。
- 降级：`ctx.llm` 缺失、`listProviders` 抛错/非数组、单个 `listModels` 失败/超时（默认 5s）都不会崩溃；整体不可用时返回静态 providers + `dynamic:{status:"dynamic_unavailable"}`，不改变旧静态检测行为；单个 provider 失败只记 `errors`。
- 任何动态 provider 都走通用评估；**无来源证明免费的动态 provider 一律 blocked `free_evidence_unavailable`**，不会因为名字或 `-free` 后缀当免费。

## 2. OFM 免费证据（只读公开数据）

- 首期仅 `our-free-model` 与 `our-free-model-region` 两个 OFM route 有免费证据源；只读 `$DSH_HOME/our-free-model/` 的公开字段：
  - `catalog.json`：free-lane 模型目录（`entries[].id` + 文件 sha256）；
  - `settings.json`：只取白名单 `enabled` / `hideFreeModels` / `exposeRegionModels` / `combos` 的 `id/name/models`（**绝不读取/输出** `gatewayKeys`、`feedbackAuth` 等凭据字段）；
  - `availability.json`：只取 `lane.state/at` 与 `results`/`manualResults` 的 `state` 汇总。
- 免费证据必须同时满足：`settings.enabled === true`、`hideFreeModels !== true`、模型 id 在 `catalog.json.entries` 中、模型由当前 provider 的 `listModels` 广告、且不是 combo/聚合/账号条目（排除 `combo:` 前缀、`~` 前缀、`@` 账号、含 `/` 的聚合/路由别名、`settings.combos` 的 `id/name`）；route 为 `our-free-model-region` 时还需 `exposeRegionModels !== false`（否则 `region_models_not_exposed`）。**`-free` 后缀本身零权重**；combo 成员（同一 id 也在 catalog 中）仍按直接模型评估，非 catalog 成员在目录门槛即被 blocked。
- 证据记录：`freeEvidence:"ofm_free_lane_catalog"` + `freeEvidenceSource:{file:"catalog.json", catalogSha256}`。数据缺失/坏格式（含数组而非对象）→ fail-closed `free_evidence_unavailable`。

## 3. 固定门顺序与 blocked 原因

顺序固定：**免费证据 → 参数证据 → 通用文字/工具元数据 → 实时 allowedModels → OFM availability 预检 → 动态 smoke**。每个未通过模型都进 `blocked`（含 `provider/model/reason/checks`），首个失败即结论。

| 门 | 通过条件 | 失败 reason |
|---|---|---|
| 免费证据 | 见 §2 | `free_evidence_unavailable` / `no_free_price_evidence` / `region_models_not_exposed` |
| 参数证据 | 总参数（MoE 总参数）≥100B，来源可核查：公开参数证据表、模型 description/id 或注入的 `parameterEvidence` | `params_unknown_or_lt_100b` |
| 文字/工具 | 非 embedding/音乐/语音等；输入模态含 text；工具元数据未显式拒绝（未知允许进入 smoke，由 tool probe 判定） | `not_general_text_chat` / `tools_unsupported` |
| allowedModels | `allowed.status === "ok"` 且 `(provider, model)` 在实时列表中 | `allowed_models_unavailable` / `not_in_allowed_models`（**不发起 smoke**） |
| availability 预检 | `lane.state` 不是 `quota`/`locked`；该模型 `results`/`manualResults` 不是 `throttled`/`unavailable`/`region-blocked`（两条 OFM route 都检查） | `free_lane_quota` / `free_lane_locked` / `ofm_throttled` / `ofm_unavailable` / `ofm_region_blocked`（**不调用 stream**） |
| 动态 smoke | `ctx.llm.stream` 有界单次：text 返回 `PRW_FREE_OK`，tool 发出 `prw_probe_tool({"ok":true})`，PM/Review/WH role 返回约定 JSON；使用 `free`/`role` 同一探针常量 | `http_429` / `http_<n>` / `timeout` / `aborted` / `token_mismatch` / `tool_call_missing` / `role_format_mismatch` / `dynamic_probe_unavailable`；单次无重试 |

- 当前 OFM 11 个模型都未在 `allowedModels` → 实际门链在 allowedModels 或参数门就停住，**本次 0 次动态 smoke**（不是被 quota 阻断；quota 是同时观测到的可用性状态，用于未来放行后的预检）。
- 动态 smoke 只由 `fullDetect`/`verifyPinnedRoute`（完整检测/定向复验）在全部前置门通过后发起，预算 text+tool+3 role = 5 次/候选；`fastCheck` 至多一次 text 探针、不授予 verified。

## 4. 公开参数证据表（`lib/prw-free-ofm-parameter-evidence.json`）

- 采集：2027-01-01 只读访问 OpenRouter 公开模型目录（`https://openrouter.ai/api/v1/models`，无凭据），仅收录公开描述**明确写出总参数且 ≥100B** 的条目；不猜、不编造、不把激活参数当总参数。
- 当前条目：`mimo-v2.6-flash-free` = 309B（`xiaomi/mimo-v2.6-flash`，证据 “309B total parameters and 15B activated”）；`nemotron-3.5-super-vl-free` = 120B（`nvidia/nemotron-3.5-super-vl`，证据 “12B active parameters out of 120B total”）。URL 见 JSON。
- 表项只是参数证据，不代表当前免费/可用/支持工具，仍必须过免费证据 + allowedModels + 预检 + 新鲜 smoke；模型更新后可能失效。
- 其他 9 个 OFM 模型：公开目录无匹配/只有“lightweight”等非总参数描述 → 不收录。已知 `nemotron-3.5-lightning` 约 30B、`flint-v1.1` 约 39.8B（<100B），其余未知 → 全部 blocked `params_unknown_or_lt_100b`。

## 5. 本次本机只读筛选结果（2027-01-01）

- 数据：`DSH_HOME=/home/agent/dsh-live/home`；`catalog.json` 11 个 free-lane 模型，sha256 `c7e4a1564c4e533ba0d453e81b293b4e7a308203f6e00fd8669b8ff44446159b`；`settings` enabled=true / hideFreeModels=false / exposeRegionModels=true / combos=2；`availability` lane=`quota` @ `2026-12-31T03:30:46Z`（results: big-pickle、mimo-v2.6-flash-free = throttled；其余多数 unknown）。
- 实时 profile：`$DSH_HOME/profiles/fnos/cordis.patch.yml`，`allowedModels` 16 条，**无 `our-free-model` / `our-free-model-region` 条目**；profile sha256 `7a4b68f800f6709fd2be7cfccd7435711ba23ae89096570f22d715b86281488f`（未修改）。只读评估方法：以 `catalog.json` 成员构造与 OFM `listModels` 等价的模型行（`inputModalities:["text"]`、description 为空）走同一评估函数；**不是**真实 `ctx.llm.listModels`（PM 子会话无 live ctx.llm），也**未执行真实推理 smoke**。

`our-free-model`（`our-free-model-region` 评估结论相同：同样未在 allowedModels/参数门停住）：

| 模型（11 个） | 免费证据 | 参数证据 | 工具 | allowedModels | availability | smoke | 结论与原因 |
|---|---|---|---|---|---|---|---|
| big-pickle | OK（free lane catalog） | 无 ≥100B 证据（未知） | 未到该门 | 不在 | lane=quota; results=throttled; manual=unknown | 未执行 | **blocked** `params_unknown_or_lt_100b` |
| mimo-v2.6-flash-free | OK | 309B（OpenRouter 描述） | 未知（需 smoke） | **不在** | lane=quota; results=throttled; manual=unknown | 未执行（allowedModels 门） | **blocked** `not_in_allowed_models` |
| deepseek-v4.1-flash-free | OK | 无 ≥100B 证据（未知） | 未到该门 | 不在 | lane=quota; manual=unknown | 未执行 | **blocked** `params_unknown_or_lt_100b` |
| iceman-free | OK | 无 ≥100B 证据（未知） | 未到该门 | 不在 | lane=quota; manual=unknown | 未执行 | **blocked** `params_unknown_or_lt_100b` |
| nemotron-3.5-super-vl-free | OK | 120B（OpenRouter 描述） | 未知（需 smoke） | **不在** | lane=quota; manual=unknown | 未执行（allowedModels 门） | **blocked** `not_in_allowed_models` |
| jev-1.13-free | OK | 无 ≥100B 证据（未知） | 未到该门 | 不在 | lane=quota; manual=unknown | 未执行 | **blocked** `params_unknown_or_lt_100b` |
| nemotron-3.5-lightning-free | OK | 无 ≥100B 证据（公开约 30B） | 未到该门 | 不在 | lane=quota; manual=unknown | 未执行 | **blocked** `params_unknown_or_lt_100b` |
| hy4-flash-free | OK | 无 ≥100B 证据（未知） | 未到该门 | 不在 | lane=quota; manual=unknown | 未执行 | **blocked** `params_unknown_or_lt_100b` |
| muse-ember-1.1-free | OK | 无 ≥100B 证据（未知） | 未到该门 | 不在 | lane=quota; manual=unknown | 未执行 | **blocked** `params_unknown_or_lt_100b` |
| flint-v1.1-free | OK | 无 ≥100B 证据（公开约 39.8B） | 未到该门 | 不在 | lane=quota; manual=unknown | 未执行 | **blocked** `params_unknown_or_lt_100b` |
| crux-alpha-free | OK | 无 ≥100B 证据（未知） | 未到该门 | 不在 | lane=quota; manual=unknown | 未执行 | **blocked** `params_unknown_or_lt_100b` |

- **合格项：0**；**未修改 profile / `allowedModels`**（无备份、无追加）；`our-free-model`、`our-free-model-region` 均未加入。
- 未执行真实 smoke 的原因：当前 11 个都过不了 allowedModels/参数门，门链在 smoke 之前停止（0 次 stream 调用）；PM 子会话也没有 live `ctx.llm`。没有为了凑数放宽门槛、伪造 smoke 或参数。
- 原始只读评估数据：任务目录 `work/evidence/ofm-eval-report.json`（不含 profile 正文/凭据）。

## 6. allowedModels 追加（仅全部合格项；本次未触发）

- `appendAllowedModelsToProfile({profilePath, entries})` 为代码层强制门：每项必须带 `provider/model`、`freeEvidence`、`parametersB >= 100`、`parametersSource`（公开来源需带 `parametersUrl`）、`allowedModels:true`、`smoke:{textOk:true, toolOk:true, roles:[PM,Review,WH]}`、`verifiedAt`；缺一 → `{ok:false, code:"not_qualified"}` 且整批不写。
- 写入流程：读取 → 唯一 `allowedModels:` 块（缺失/多处/格式异常 fail-closed）→ 去重 → 按既有缩进插入 → 备份 `cordis.patch.yml.bak-before-ofm-allowed-<YYYYMMDD-HHmmss>`（继承原文件 mode）→ 临时文件（`wx`、继承 mode）→ rename；返回计数、新增/跳过条目、备份文件名与前后 sha256，**绝不返回文件正文/敏感行**；0 条不写不备份；写入后用 `parseAllowedModels` 回读校验。
- 测试用临时 profile 验证了以上路径（含合格写入、缺 proof 拒绝、重复跳过、坏格式 fail-closed、权限继承、备份内容与哈希），未触碰真实 profile。

## 7. 限制与未验证项（如实）

- **真实 OFM 推理 smoke 未执行**：原因是门链在 allowedModels/参数门停止（且 PM 无 live `ctx.llm`），不是验证通过。后续需要：授权/加入合格项（当前 0 个）→ 下次开启免费 PRW 时由 Host 用真实 `ctx.llm.stream` 做 text+tool+role smoke；或用 live 根会话显式重新验证。
- **OFM 免费 lane 当前 `lane.state=quota`**（观测于 2026-12-31T03:30:46Z），且 big-pickle/mimo throttled：即使放行/有参数证据，真实 smoke 也可能被限流/配额阻断（429/quota/timeout 均 blocked，单次不重试）。
- **参数证据**来自 OpenRouter 公开目录描述（非厂商权重页逐一核对；HuggingFace 直连当时超时），仅 2 个模型有 ≥100B 证据；表项会随公开目录更新失效。
- **工具能力**未由元数据确认（OFM `listModels` 不返回工具字段），必须由 tool smoke 验证；本次未到该步。
- **真实 DSH 桌面/live `ctx.llm` 下的发现与 smoke 未端到端验证**：自动化以 fake `ctx.llm`/fake OFM 文件/临时 profile 验证；`index.js` 已按 `ctx.llm`/`ctx.get("llm")` 只读接入 `getDynamicProviderEnv` 与 `dynamicProbe`。
- OFM 免费 lane 的“免费”是插件自身目录/lane 语义，不是价格字段；不保证长期免费/不被限流/不转收费；本功能不宣称全员免费或永久免费。仍沿用：默认可能收费、开启才检测、FREE_SILENT 零扫描、DEGRADED 300s 快检（只出 candidate/negative/unknown）、手动 pin 优先、不自动切 Lead、free 仅本次运行、重启 OFF、不付费兜底。
- 本功能不读/不写 OFM 插件或其数据目录（只读公开状态文件）；不读 OFM 凭据。
- 后续类似插件：只要经 `ctx.llm` 注册 provider，就会被发现并逐模型输出 blocked（缺免费证据 → `free_evidence_unavailable`）；要为某插件建立免费证据源，需要按本模块模式增加可核查的免费证据适配（不得仅凭 `-free` 名称）。

## 8. 测试与验证证据

- 新增 `test/prw-free-dynamic-ofm.test.mjs`（26 tests，注入式、不联网）：发现/去重/超时/不可用、lazy `getLlm`、刷新、OFM 白名单/坏数据 fail-closed、门顺序与全部 blocked 原因、两条 route、预检 0 probe、429 单次、工具/role 失败、stream adapter（token/tool/finish error/脱敏）、`fastCheck`、`verifyPinnedRoute`、`appendAllowedModelsToProfile`（临时 profile）、controller + 真实 detector + fake `ctx.llm` 的 enable/再次 enable/revalidate/降级、真实本机 OFM 数据只读断言（0 OFM verified、不写 profile、不调用真实 stream）。
- 回归：`node --test test/prw-free-*.test.mjs` → 105 tests / 105 pass / 0 fail；全量 `node --test test/*.test.mjs` → **568 tests / 567 pass / 0 fail / 1 skipped / exit 0**（2027-01-01 自测）。
- 本机只读评估：任务目录 `work/evidence/ofm-eval-report.json`、`work/evidence/ofm-eval-summary.json`。
