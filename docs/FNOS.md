# dsh-prw 在 fnOS / Linux 上运行与测试

本文记录 dsh-prw 从 Windows 迁移到 fnOS 后的运行环境、集成测试启动方式、反馈上传令牌渠道与已知限制。
仓库其余文档（README、PREVIEW、CHANGELOG、MIGRATION-SINGLE-ENTRY 等）里的 Windows/PowerShell 描述仍按历史记录保留，本文件只描述 fnOS/Linux 侧。

## 1. 环境事实（2027-01-01 迁移后）

| 项目 | 值 |
| --- | --- |
| `DSH_HOME` | `/home/agent/dsh-live/home`（物理落盘 `/vol1/dsh/home`） |
| 活动 profile | `fnos`（`$DSH_HOME/profiles/fnos`；`desktop` 为 Electron 保留名，未使用） |
| DSH CLI | `/home/agent/dsh-live/npm-global/bin/dsh`（symlink → `/home/agent/dsh-live/npm-global/lib/node_modules/@deepseek-ai/dsh/lib/bin.js`） |
| packageroot（`DSH_INSTALL_DIR`） | `/home/agent/dsh-live/npm-global/lib/node_modules/@deepseek-ai/dsh` |
| DSH 版本 | `0.4.0-rc.2`（`dsh --version`） |
| Node | `/opt/dsh-node/v24.24.0/bin/node`（v24.24.0） |
| 插件仓库 | `/home/agent/dsh-live/workspace/default-workspace/dsh-pjw` |
| 桌面目录 | 无 `~/Desktop`（也没有 `~/OneDrive/Desktop`） |
| GitHub CLI | 无 `gh` |

fnOS 是无显示/无桌面会话的主机，自动化只能走代码/CLI/服务日志，不能依赖 CUA 点击界面。
DSH Web 服务为 `dsh-web.service`，浏览器入口见工作区 `AGENTS.md` 的 fnOS 段。

## 2. 测试怎么跑

在仓库根目录：

```bash
# 全量（71 个测试文件）
node --test test/*.test.mjs

# 定向集成测试（会真实启动隔离 DSH profile + 本地 mock LLM）
node --test test/prw-single-entry-compat.test.mjs
node --test test/prw-single-entry-enforcement.test.mjs
node --test test/prw-single-entry-lifecycle.test.mjs
node --test test/prw-single-entry-negative.test.mjs
node --test test/prw-single-entry-nested-wait.test.mjs
node --test test/prw-free-p2-lifecycle.test.mjs
node --test test/daily-mode-isolated.test.mjs
node --test test/daily-mode-timeout.test.mjs
```

### 2.1 集成测试 harness 的跨平台启动

`test/fixtures/prw-single-entry/lifecycle/harness/iso.mjs` 的 `runDsh()` 按平台解析真实 DSH CLI：

- **win32（保留历史行为）**：默认 `C:\Users\Administrator\AppData\Local\Programs\DeepSeek Harness\DeepSeek Harness.exe`，参数 `--expose-internals <...>\resources\app.asar\dsh\node_modules\@deepseek-ai\dsh-desktop-host\lib\cli.js --profile <p> ...`，子进程环境 `ELECTRON_RUN_AS_NODE=1`。`PRW_DSH_EXE` 可覆盖 exe 路径。
- **POSIX（Linux / fnOS，默认路径）**：`<node> <@deepseek-ai/dsh 包根>/lib/bin.js --profile <p> [--patch <overlay> ...]`。包根按以下顺序解析：
  1. `PRW_DSH_INSTALL_DIR`（若含 `lib/bin.js`）；
  2. `DSH_INSTALL_DIR`（若含 `lib/bin.js`）；
  3. `PATH` 上的 `dsh`（realpath 指向 `<包根>/lib/bin.js` 且 `package.json` 的 name 为 `@deepseek-ai/dsh`）。
- **POSIX 显式覆盖**：`PRW_DSH_EXE` 指向 `.js/.mjs/.cjs` 时用 node 执行该脚本；指向其它可执行文件/包装脚本时直接 spawn。`PRW_DSH_NODE` 可覆盖 node 路径（默认 `DSH_NODE_EXECUTABLE` 或当前 `process.execPath`）。
- 若都找不到，`runDsh()` 立即 reject 并提示设置 `PRW_DSH_EXE` 或 `PRW_DSH_INSTALL_DIR`，不再以 ENOENT 静默挂起。

隔离与清理：

- 每次运行都创建隔离 `DSH_HOME`（`<case>/home`），子进程环境先移除 `DSH_PROFILE_DIR`、`DSH_PROFILE`、`DSH_SESSION_ID`、`DSH_SHELL`、`DSH_WEB_URL`、`DSH_NODE_EXECUTABLE`、`DSH_INSTALL_DIR`、`DSH_HOME`，再写入隔离 `DSH_HOME`；不写真实 `$DSH_HOME`。
- 超时：先 `SIGTERM`，500ms 后 `SIGKILL`，定时器 `unref()`；等待子进程 `close` 后关闭日志 fd 并 resolve（极端情况 5s 有界兜底，`unref()`）。spawn 失败立即清理定时器/fd 并 reject。
- mock LLM 的 HTTP server 在 listen 后 `unref()`，断言失败未调用 `mock.close()` 时不会拖住测试进程。
- 测试证据默认落在 `<workspace>/.dsh/tasks/2026-12-27-daily-mode/work/regression/runs/qa/<group>/<name>/`（`PRW_QA_TASK_DIR` 可改）；daily-mode 用例默认落在 `.../2026-12-27-daily-mode/work/evidence/isolated/`（`PRW_DAILY_EVIDENCE_DIR` 可改）。这些是既有测试约定，不属于本插件运行时写入位置。

### 2.2 真实 profile / 安装目录不变的校验

`test/prw-single-entry-compat.test.mjs` 的 `hashReal()` 在运行前后分别对“真实 profile 目录”和“DSH 安装目录”做文件哈希对比，只输出文件数与聚合哈希，不输出文件内容：

- 用户目录：`HOME` → `USERPROFILE` → `os.homedir()`；
- `DSH_HOME`：`process.env.DSH_HOME` → `<home>/.dsh`；
- profile：`DSH_PROFILE`，未设置时优先 `desktop`（若存在），否则 `fnos`；
- 安装目录：`PRW_DSH_INSTALL_DIR` / `DSH_INSTALL_DIR` → PATH 上 `dsh` 的 `<包根>` → win32 回退历史安装路径；
- 目录不存在时文件数为 0，测试会把 `hashTargetsPresent` 记为 `false` 并使断言失败（不会让“空对空”哈希蒙混通过）。`assertions.json` 记录 `realProfileFiles`/`installDirFiles`。

## 3. 反馈上传 / who triage 的 GitHub 令牌渠道

`lib/prw-feedback-upload.mjs` 的 `defaultTokenProvider()` 按以下顺序在内存中取 token（只返回用途/来源，不写日志、不打印值）：

1. `PRW_FEEDBACK_TOKEN_FILE` 指向的文件（显式覆盖；设置了但读不到/无效时直接返回空，不回退其他渠道）；
2. `$DSH_HOME/prw/feedback-token`（平台无关候选；文件不存在时读不到即跳过，等价于未配置）；
3. `~/Desktop/token.txt`、`~/OneDrive/Desktop/token.txt`（Windows 历史候选，存在且为单行 token 才读）；
4. `gh auth token`（本机无 `gh` 时自动跳过）。

文件格式要求：UTF-8（可带 BOM）、**仅一行**非空白 token、token 内不能含空白；多行/空文件一律视为无效（返回空，不抛错、不落盘）。

### fnOS 上如何配置（推荐显式环境变量）

1. 由用户本人在本机创建受限权限文件（不要提交到 git、不要复制进任务文档/聊天/日志）：

   ```bash
   install -m 600 /dev/null /home/agent/dsh-live/home/prw/feedback-token
   # 用编辑器把单行 token 写进该文件（不要 `echo` 到命令历史；不要用 cat 回显）
   chmod 600 /home/agent/dsh-live/home/prw/feedback-token
   ```

2. 二选一（或同时）：
   - 在启动 DSH 服务的环境中设置 `PRW_FEEDBACK_TOKEN_FILE=/home/agent/dsh-live/home/prw/feedback-token`（首选，路径可放任意仅本人可读位置）；
   - 或把单行 token 放到 `$DSH_HOME/prw/feedback-token`（本文档的默认候选位置，无需额外环境变量）。
3. 权限建议：目录 `prw/` 与 token 文件都只允许运行 DSH 的用户读写（`700`/`600`）；不要放在仓库、工作区、任务目录或可被浏览器访问的静态目录里。
4. 修改 `dsh-web.service` 环境属于仓库外操作，需要时由用户/运维执行并 `systemctl restart`；本仓库代码不读取/不修改该服务配置，也不会自动创建或写入 token 文件。

### 未配置时的表现与限制

- 本机当前（2027-01-01）**未配置 token、无 `gh`**：`$DSH_HOME/prw/auto-feedback.json` 中的多条记录会以 `missing_token`/`failed` 结束，自动上传不会成功；`prw-feedback-triage` 的 GitHub 部分会跳过或标为无 token（本地状态分析仍可用）。
- 配置 token 后，自动上传/who triage 的 GitHub 查询才具备真实调用条件；真实 GitHub 上传与查询未在本次迁移适配中验证（不打印 token，也不在测试中访问真实 GitHub）。
- 这是开发辅助工具，按“现状”提供，不保证结果；凭据只从上述本机位置读取，插件不会把 token 写入仓库、任务文件、反馈正文或日志（上传器已有 `scrubToken` 与 DTO 白名单）。不要把 token 发到聊天或 issue 内容里。

## 4. HANDOFF 凭据位置提示

`lib/prw-context-handoff.mjs` 的 `defaultCredentialLocations()` 只列**位置**，不读内容：

- `~/.npmrc`（npm 登录凭据）；
- `$DSH_HOME/.credentials.yaml`（DSH 模型/服务凭据）；
- `~/Desktop/token管理`（仅当该目录存在才列，Windows 历史位置）；
- `$DSH_HOME/prw/feedback-token`（仅当文件存在才列，fnOS/Linux 反馈令牌位置）。

每条只记录 `name/purpose/location/exists/valid:"未知（未读取）"/twoFactor:"本人处理（如有）"`；不记录 token 值。

## 5. 迁移遗留与未提交改动处理（2027-01-01）

- `skills/review/SKILL.md`：迁移后只是整文件行尾由 LF 变成 CRLF，内容无变化（`git diff --ignore-space-at-eol` 为空）；已恢复为 HEAD 版本，减少无关 diff。
- `test/prw-feedback-upload.test.mjs`：仅末行行尾变化；已恢复为 HEAD 版本。
- `test/prw-session-fresh.test.mjs`：保留 `DSH_HOME=/home/agent/dsh-live/home` 的 fnOS 用例（`resolveDshHome` 语义：`DSH_HOME` 已是 `.dsh` 目录时不再追加 `.dsh`），并保留 `path.join("C:\\Users\\Administrator", ".dsh")` 的跨平台 fallback 断言。
- 历史会话原文/附件中的 Windows 路径未改写；迁移时已批量改写的配置/任务路径备份在 `/home/agent/dsh-live/home/backups/rewrite-*`（见迁移项目 REPORT.md/RUNBOOK.md）。旧 Windows profile `desktop` 目录仍保留在 `$DSH_HOME/profiles/desktop`，当前活动 profile 为 `fnos`。

## 6. 已知限制与未验证项

- **Windows 分支未在本机实跑**：win32 保留原桌面 exe/`--expose-internals` 逻辑只是静态保留；本次仅在 fnOS/Linux 上实测 POSIX 路径。
- **全量测试中的并行任务**：`2027-01-01-prw-dynamic-free-providers`（PM-57）并行修改 free provider 相关文件与其测试，全量结果以其工作树状态为准；本任务不改这些文件，失败项如实记录为并行基线。
- **真实 GitHub 上传/查询未验证**：本机无 token/gh；仅用 dummy 临时文件做了 token 读取顺序、无效文件、凭据位置列出的自测（见任务证据 `work/evidence/token-selftest.json`），未碰真实 token。
- **真实桌面/UI 走查未做**：fnOS 为无头主机，Web 侧栏的 token 来源文案仍沿用既有 `desktop-token` 标签（`TOKEN_SOURCES` 白名单未改），仅表示“本机文件凭据可用”。
- **`prw-feedback-triage.mjs` 帮助文本**仍写旧渠道链，未在本任务写范围内修改；以本文档和 `lib/prw-feedback-upload.mjs` 注释为准。
- **自动上传“默认勾选”等既有约定**不受本次改动影响；本机 token 未配置时不会产生成功上传。
- **安装目录哈希体积**：fnOS 上真实 profile 约 7,111 个文件、DSH 安装目录约 44,187 个文件；compat 测试会流式哈希两次，耗时约数秒到数十秒，属预期。

## 7. 验证记录（2027-01-01，fnOS）

- 修复前：8 个集成测试文件（`daily-mode-isolated`、`daily-mode-timeout`、`prw-free-p2-lifecycle`、`prw-single-entry-compat/enforcement/lifecycle/negative/nested-wait`）均因 `spawn C:\Users\Administrator\...\DeepSeek Harness.exe ENOENT` 失败并挂起（25s 超时 exit=124）。
- 修复后：上述 8 个文件全部通过（21 个测试，0 fail），compat 断言 `realProfileFiles=7111`、`installDirFiles=44187`、`realProfileUnchanged=true`、`installDirUnchanged=true`。
- 全量：`node --test test/*.test.mjs` 的运行日志与退出码见任务目录 `work/evidence/full-test-after.log` 与 `full-test-after.exit`（与 PM-57 并行工作树状态对应）。

## 附：在 fnOS 上发布 / 维护 npm 与 GitHub（2027-01-02 补充）

- fnOS 本机已具备：`node v24.24.0`、`npm 11.21.3`、`pnpm`、`python3 3.11`、`git`、`curl`、`jq`；**没有 `gh` CLI**（发布脚本直接走 GitHub REST API，不需要 gh）。
- GitHub 推送/反馈令牌（文件仅 `agent` 可读 `600`，不要打印/提交）：
  - `$DSH_HOME/prw/release-push-token`：用于 GitHub main 发布推送，`PRW_PUSH_TOKEN_FILE=<该文件> PRW_PUSH_MESSAGE=... node <release/api-push-release.mjs>`；
  - `$DSH_HOME/prw/feedback-token`：反馈上传与周报只读查询的默认候选（`defaultTokenProvider` 自动读取，无需额外 env）。
- npm 发布认证：fnOS 当前 **没有 npm 认证**（`npm whoami --registry=https://registry.npmjs.org` → ENEEDAUTH）；历史上 npm 认证在 Windows 主机的 `%USERPROFILE%\.npmrc`（该主机可能离线）。在 fnOS 上首次配置需由用户本人完成（需要 2FA/登录，不由智能体代填）：
  1. 在 fnOS 终端执行 `npm login --registry=https://registry.npmjs.org`（或由用户在个人 npm 账号生成 token 后仅写入 `~/.npmrc`，`chmod 600`，不要把 token 发到聊天/任务文件/仓库）；
  2. 验证 `npm whoami --registry=https://registry.npmjs.org`；
  3. 发布/补标签可直接在 fnOS 执行（无需 Windows/winpty）：
     - `npm publish <tarball.tgz> --tag latest --access public --registry=https://registry.npmjs.org`
     - `npm dist-tag add dsh-prw@0.6.0 beta --registry=https://registry.npmjs.org`
- 发布打包：先暂存（`cp -p`）并移出 PM-24 四个未跟踪文件（`bin/prw-execution-plan.mjs`、`lib/prw-execution-plan.mjs`、`test/prw-execution-plan.test.mjs`、`execution-plan.json`），`npm pack` 后按原样恢复并用 sha256 核对；当前 0.6.0 发布包 167 files、8,833,966 bytes、shasum `ac55dfc22fdddc50ddb65cf3b405bfdcc74e5b86`。
- 当前状态（2027-01-02）：`dsh-prw@0.6.0` 已发布 npm **latest=0.6.0**；**beta 仍为 0.5.1**，需 npm 认证后执行上面 `dist-tag add` 补齐。
