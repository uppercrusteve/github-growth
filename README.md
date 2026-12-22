# github-growth

[![CI](https://github.com/uppercrusteve/github-growth/actions/workflows/ci.yml/badge.svg)](https://github.com/uppercrusteve/github-growth/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/node-%3E%3D20-339933.svg)](package.json)

> 一个零依赖、本地优先的 GitHub 增长账本：每天记录你**自有非 fork 仓库**的 Stars、Forks、Traffic 与 Actions 健康度，生成一份不灌水的中文变化简报，并用 7 天窗口观察增长实验。

只依赖 Node.js 内置模块（Node ≥ 20，当前 CI 覆盖 20 / 22 / 24），不需要安装任何第三方包，不需要服务器或数据库。数据只写在你自己的磁盘上。

**English TL;DR** — Zero-dependency Node.js CLI that snapshots stars/forks/traffic/Actions for your own non-fork GitHub repositories, diffs them against earlier snapshots, and writes a Chinese Markdown brief with 7-day experiment observations. Quick start: copy `secrets.example.json` to `secrets.local.json`, fill in read-only tokens, run `node src/cli.mjs snapshot` then `node src/cli.mjs report`; verify offline with `npm test` or preview output with `npm run demo`. Node.js 20+, MIT.

想先看输出长什么样？[示例简报](docs/EXAMPLE_REPORT.md) 由当前代码对合成数据离线生成，并在首行明确标注为**示例数据**。

## 它做什么 / 不做什么

**做**

- 采集自有非 fork 仓库的 Stars、Forks、open issues、releases、workflows、Actions 最新运行状态，以及 GitHub Traffic 的 views / clones / referrers / popular paths。
- 每次运行保存一份本地 JSON 快照（原子写），并与上一快照、当日首份快照、历史基线比较。
- 生成 Markdown 简报：核心指标、增长来源、流量 Top、Actions 待修复 / 已恢复、数据缺口、实验窗口观察、最多 3 条数据驱动的下一步实验。
- 记录你自己的增长实验（`experiments.jsonl`），在报告中展示窗口内观察值；没有变化的日子只输出短摘要。
- API 失败时明确标记为不可用，**不把失败写成 0**；核心采集失败保留旧快照，并写出“数据不可用”的说明。

**不做**

- 不是托管的 SaaS、仪表盘或网页服务；没有遥测，不会向外发送数据，除了请求 GitHub REST API。
- 不修改你的仓库、workflows、secrets 或 GitHub 设置，也不会自动 commit / push 报告。
- 不统计别人的仓库、fork 仓库；`/user/repos` 返回的、由当前 token 所属账号拥有且 `fork === false` 的仓库才会计入。
- 不提供 GitHub 不提供的数据：Traffic 只有近 14 天滚动窗口，且通常滞后 1–2 天。
- 不做因果归因：7 天实验窗口只展示观察值，相关性不等于因果。
- 目前生成的简报和 CLI 提示为中文；日期口径固定为 `Asia/Shanghai`。

## 快速开始（约 1 分钟）

前置：Node.js ≥ 20 和 git。**无需 `npm install`**。

```bash
git clone https://github.com/uppercrusteve/github-growth.git
cd github-growth

# 1. 创建本地凭证文件（它已在 .gitignore 中）
cp secrets.example.json secrets.local.json
# Windows PowerShell 用：Copy-Item secrets.example.json secrets.local.json

# 2. 编辑 secrets.local.json，把两个占位值替换成你的只读 GitHub token
#    同一个 token 同时有权限时，两个键填同一个值即可。

# 3. 采集一次，再生成报告（--date 可省略，默认今天；也可填任意 YYYY-MM-DD）
node src/cli.mjs snapshot --date 2026-12-22
node src/cli.mjs report   --date 2026-12-22

# 4. 打开生成的简报
#    outbox/2026-12-22.md；快照在 data/2026-12-22.json
```

**不配置 token、不联网也能一键验证：**

```bash
npm test          # 35 个离线测试：本地夹具 + 127.0.0.1 回环 stub，不访问真实 GitHub
npm run demo      # 打印由合成数据生成的示例简报（与 docs/EXAMPLE_REPORT.md 一致）
```

`baseline/history_baseline.json` 是作者账号在 2026-12-22 的起点（48 / 自有非 fork 仓库 → 5 stars / 2 forks），报告会据此显示“较历史基线”。新用户请把它改成自己的起点（字段：`date`、`total_stars`、`total_forks`、`total_repos`），或删除该文件让报告显示“本次运行未加载历史基线”。`baseline/` 下的原始基线和首次简报仅是该起点的留档。

## 配置与凭证

### secrets 文件

`secrets.example.json` 只有两个键（占位符，不是真实 token）：

```json
{
  "github_token": "REPLACE_WITH_READ_ONLY_GITHUB_TOKEN",
  "git_token": "REPLACE_WITH_READ_ONLY_GITHUB_TOKEN"
}
```

- `github_token`：调用 `/user`、`/user/repos`、releases、Actions workflows / runs、fork 明细。
- `git_token`：用于 Traffic 四个端点与带 `star+json` 的 stargazer 明细。
- 两个键分开是因为两组的权限要求不同；**若一个 token 对这些端点都有权限，两个键填同一个 token 即可**。如果 `git_token` 读取 Traffic 或 Stargazers 时返回 403，请为它单独换一个对该仓库有管理/推送权限的 token，并把错误详情写进 issue 时先脱敏。

加载顺序（先命中者生效）：

1. `snapshot` / `daily` 的 `--secrets FILE` 参数（显式指定的文件不存在会直接报错，不会回退；`report` 只读本地快照，不需要 secrets）。
2. 环境变量 `GITHUB_GROWTH_SECRETS`（路径）。
3. 项目根目录的 `secrets.local.json`。
4. 环境变量 `GITHUB_GROWTH_GITHUB_TOKEN` 与 `GITHUB_GROWTH_GIT_TOKEN`（必须同时设置）。
5. 没有任何可用配置时，报错并提示从 `secrets.example.json` 创建。

原来的单用户部署把 secrets 放在项目同级的 `repo-steward/secrets.local.json`。新版本默认不再把项目外路径当作候选；如需兼容这种布局，设置 `GITHUB_GROWTH_LEGACY_SHARED_SECRETS=1` 且项目根没有 `secrets.local.json` 时才会读取 `../repo-steward/secrets.local.json`。

`scripts/daily.mjs` 同样按上述顺序解析，也支持：`GITHUB_GROWTH_ROOT`（项目根）、`GITHUB_GROWTH_SECRETS`（secrets 路径）、`GITHUB_GROWTH_API_BASE`（仅测试/自建 GitHub Enterprise 用，http/https）、`GITHUB_GROWTH_DATE`（覆盖日期）。CLI 通用参数：`--root DIR`、`--secrets FILE`、`--api-base URL`、`--date YYYY-MM-DD`。

### Token 最小权限（只读即可）

工具只发 `GET` 请求，不需要任何写权限。GitHub 不同 token 类型的权限名称不同，依据本仓库实际调用的端点：

| 用途 | 用到的端点 | Classic PAT（粗粒度） | Fine-grained PAT（细粒度，仅选要统计的仓库） |
|---|---|---|---|
| 身份与自有仓库清单 | `GET /user`、`GET /user/repos` | 建议 `read:user`；访问私有仓库需要 `repo`，只统计公开仓库时 `public_repo` 即可 | 仓库权限 `Metadata: Read`（只返回 token 被授权的仓库） |
| Releases | `GET /repos/{owner}/{repo}/releases` | `repo`（私有仓库）；公开仓库 `public_repo` 即可 | `Contents: Read` |
| Actions | `GET .../actions/workflows`、`GET .../actions/runs` | `repo`（私有）；公开仓库 `public_repo` | `Actions: Read` |
| Fork 明细 | `GET .../forks` | `repo`（私有）；公开仓库 `public_repo` | `Metadata: Read` |
| Stargazer 明细（`Accept: application/vnd.github.star+json`） | `GET .../stargazers` | 需要对仓库有管理/协作者读取权限；`repo`（私有）或 `public_repo`（公开） | `Metadata: Read`（GitHub 文档还接受 `Contents: Write`）；自 2026-07 起该列表端点仅管理员与协作者可读 |
| Traffic | `GET .../traffic/views`、`.../clones`、`.../popular/referrers`、`.../popular/paths` | 需要对仓库有 push 权限（`repo`；公开仓库 `public_repo`） | `Administration: Read` |

说明：

- 对公开仓库，releases / forks / actions workflows 的读取往往不要求额外 scope；上表给的是能覆盖私有仓库与受限端点的最小集合。只统计自己的公开仓库时，用 Fine-grained PAT 勾选对应仓库并授予 `Metadata: Read`、`Contents: Read`、`Actions: Read`、`Administration: Read` 即可（Traffic 与 stargazer 明细还可能要求你是该仓库的所有者/管理员）。
- `Administration: Read` 是细粒度 token 读取 Traffic 的必要权限，不代表工具会修改仓库设置。
- token 只存在于进程内存和 `Authorization: Bearer` 请求头中；不打印、不写入命令行参数、不写入 `data/`、`outbox/`、`logs/`。错误信息经过脱敏：会抹掉所加载 token 的原文以及常见的 `github_pat_*` / `ghp_*` 形状字符串。
- `secrets.local.json` 已被 `.gitignore` 排除。请勿把真实 token 贴进 issue、PR 或截图；一旦泄露请立即到 GitHub 吊销并重新生成。

### 隐私与产物边界

- 快照会保存仓库名、描述、URL、stars/forks/open issues、stargazer 登录名与时间、fork 全名与创建时间、Traffic 明细、Actions 运行链接。**私有仓库**的名称、描述和 stargazer 信息也会进入 `data/` 与 `outbox/`；如需备份或分享，先确认这些产物可以公开。
- `data/`、`outbox/`、`logs/`、`experiments.jsonl`、`secrets.local.json` 默认不进入 git。工具不会自动 push 或发布这些文件。
- 没有第三方依赖，也没有安装脚本；`npm test` 与 `npm run demo` 不访问任何外部网络（端到端测试只连接 `127.0.0.1` 的本地回环 stub，且不读取真实 secrets 文件）。

## 指标口径与已知限制

| 指标 | 来源 | 口径与限制 |
|---|---|---|
| Stars / Forks / open issues / releases / workflows / Actions | `github_token`（`/user`、`/user/repos` 及每仓库端点） | 只合计当前 token 所属账号拥有且 `fork === false` 的仓库，按仓库名去重；`open_issues_count` 含 PR；watchers 存的是 `subscribers_count`。releases 只取最近 100 条并记录最新非草稿 release；Actions 每个仓库只取最近 100 次 runs 计算“每个 workflow 的最新 run”与 14 天内的失败日志，近 7 天失败次数用于报告，只有最新 run 仍为 `failure` / `timed_out` / `startup_failure` 才标“待修复”；之后已有更新 `success` 的标“已恢复”，不进入下一步修复。 |
| views / clones | `git_token` | GitHub Traffic 的**近 14 天滚动窗口**（含每日 UTC 日桶），不是单日数据，通常滞后 1–2 天。多仓库合计是各仓库之和；`unique` 也是各仓库 unique 相加，跨仓库未去重。`clones` 容易把 CI、镜像、bot 和重复拉取算进去，适合看趋势，不宜当作真实用户数。缺失时显示“—（不可用）/ 未按 0 计”。 |
| referrers / popular paths | `git_token` | 正确端点为 `/traffic/popular/referrers` 与 `/traffic/popular/paths`；仅返回 Top 列表。报告展示跨仓库合并后的 Top 3。 |
| 新 stargazer / 新 fork / 新 Release | 与上一份成功快照的明细差集 | stargazer 时间取 `starred_at`，fork 时间取 fork 仓库 `created_at`，换算到 `Asia/Shanghai` 日历日；Release 比较最新 tag。明细 API 失败时标记 partial / unavailable，不会声称“无新增”。分页上限：每仓库最多 1,000 个 stargazers、500 个 forks、1,000 个仓库清单；超出时快照记录 `truncated: true`，明细差集只覆盖已取回的页。 |
| 7 天实验窗口 | `experiments.jsonl` + 当前快照 | 窗口为 `[实验日期, 实验日期 + window_days)`；stars/forks 按事件真实时间戳折算到 `Asia/Shanghai` 日；views/clones 按 UTC 日桶落窗求和。只展示观察值，不代表因果；流量滞后会让临近结束的实验观察偏低。 |

**失败不写假 0：** 每个子 API 独立保存 `status: ok | partial | unavailable | error`、`http_status`、`error_kind`、`message`。失败时对应数值为 `null`，真正的 0（例如 `status: ok, count: 0`）正常保留。核心失败（`github_token` 401/网络失败或仓库清单失败）时：不写 `data/<date>.json`，已有当日成功快照不被覆盖；失败记录写到 `data/failed/<UTC时间>-<pid>.json`（`totals: null`），`report` 会写出“数据不可用（不使用 0 替代）”的简报。部分仓库/流量 API 失败时快照为 `status: "partial"`，简报“数据缺口”逐项列出 HTTP 状态与原因，并在流量合计标注可读取的仓库数。

**多口径对比：** `data/<date>.json` 是同一天的最新成功快照（原子替换）。它保留 `day_first`（当日首份摘要）、`comparisons.vs_day_first`、`comparisons.vs_prev_snapshot`、`comparisons.vs_history_baseline`；`changes.quiet` 只有在 stars/forks、流量、Actions 指纹和数据缺口指纹都与前一份快照相同才为 `true`，无变化日不重复展开流量/来源/Actions 表格。

## 每日简报

`outbox/<date>.md` 的结构：

1. **核心指标**：Stars / Forks 的当前值，以及较前一快照、较当日首次快照、较历史基线的差值。
2. **增长来源**：新 stargazer、新 fork、新 Release；首份快照展示已知外部 stargazer / forks。
3. **流量 Top**：近 14 天 views / clones 合计与仓库 Top、来源 Top、热门路径 Top（有缺口时会标注）。
4. **Actions 状态**：按每个 workflow 的最新 run 判定“待修复 / 已恢复 / 其他 / 待确认”。
5. **数据缺口**：逐项列出失败的 API、HTTP 状态与原因。
6. **7 天实验窗口归因（观察值，非因果）**：窗口内观察到的 stars / forks / views / clones。
7. **下一步增长实验（最多 3 个）**：仅当有 workflow 最新 run 仍失败时先建议修复；再做浏览量最高仓库的 README 转化实验、与 fork 者对话；流量不可用时提示先修权限。

无变化日只保留核心指标表、一行“较前一快照无变化”、一行 Actions 待办或已恢复摘要、实验窗口与最多 3 个下一步。所有来自 API 的文本经 Markdown 转义后才进入简报；链接只允许 `http(s)://`。完整示例见 [docs/EXAMPLE_REPORT.md](docs/EXAMPLE_REPORT.md)（合成示例数据）。

## 命令参考

```bash
node src/cli.mjs snapshot   [--date YYYY-MM-DD]   # 采集并写 data/<date>.json（原子写）
node src/cli.mjs report     [--date YYYY-MM-DD]   # 生成 outbox/<date>.md
node src/cli.mjs daily      [--date YYYY-MM-DD]   # snapshot + report + logs/last_run.json 与 logs/daily-<date>.log
node src/cli.mjs status     [--date YYYY-MM-DD] [--json]   # 本地状态，不访问网络
node src/cli.mjs experiment add --repo <name|owner/name|all> --action "..." --hypothesis "..." [--metric stars] [--window 7] [--date YYYY-MM-DD] [--notes "..."]
node src/cli.mjs experiment list [--json]
node src/cli.mjs help
```

| 命令 | 成功 | 其他退出码 |
|---|---|---|
| `snapshot` | `0` 采集成功（含部分 API 缺口，快照 `status: partial`） | `2` 核心采集失败（认证、仓库清单或网络）→ 写失败记录，不覆盖原有当日成功快照 |
| `report` | `0` 成功生成 | `3` 当日没有成功快照或快照损坏（仍写出“数据不可用”简报）；坏参数/异常为 `1` |
| `daily` | `0` 成功或部分缺口 | `2` 核心采集失败或 secrets 不可用；`3` 报告写入失败；`1` 意外错误 |
| `experiment add` | `0` 写入 `experiments.jsonl` | 缺少必填参数、非法 metric/window/日期等为 `1` |
| `status` | `0` | — |

`--date` 是 `Asia/Shanghai` 日历日，默认今天；时间戳以 `+08:00` 写入快照。`experiments.jsonl` 每行一个 JSON，`metric` 可取 `stars | forks | stars+forks | views | clones | views+clones | all`（声明用），`window_days` 为 1–30 的整数，默认 7；`repo` 可用仓库名、`owner/name`，或用 `all` 表示全部仓库。报告总会展示 stars / forks / views / clones 四个观察值。示例：

```bash
node src/cli.mjs experiment add --repo owner/alpha \
  --action "README 首屏增加演示截图与 30 秒安装命令" \
  --hypothesis "首屏演示提升 views→star 转化" --metric stars --window 7
```

## 定时运行

`daily` 等于 `snapshot + report + 日志`，不 commit、不 push。`snapshot` / `report` 在报告日期由系统时钟按 `Asia/Shanghai` 取日；用 `--date` 可覆盖。

**Linux / macOS（cron 示例，每天 09:05 Asia/Shanghai）：**

```cron
CRON_TZ=Asia/Shanghai
5 9 * * * cd /opt/github-growth && mkdir -p logs && /usr/bin/node scripts/daily.mjs >> logs/cron.log 2>&1
```

cron 使用系统时区；如果你的 cron 不支持 `CRON_TZ`，请换成服务器本地时间对应的小时。secrets 放在项目根 `secrets.local.json`，或用 `GITHUB_GROWTH_SECRETS=/path/to/secrets.local.json` 指定。`logs/last_run.json` 记录最近一次运行的 `status`、`exit_code`、`totals`、`error` 等；日志不包含 token。

**Windows（任务计划程序）：**

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\register_task.ps1
# 每次运行 scripts\daily.mjs（默认 09:05）；可加 -Time "09:05" -TaskName "GithubGrowth-Daily"
# 卸载：powershell -ExecutionPolicy Bypass -File .\scripts\register_task.ps1 -Uninstall
```

任务计划程序按系统本地时区触发（作者机器为 `Asia/Shanghai`）。脚本会自动定位 `node`（默认路径 `C:\Program Files\nodejs\node.exe`，否则从 PATH 查找），注册当前用户的任务；运行后可用 `Get-ScheduledTask -TaskName GithubGrowth-Daily` 与 `Get-ScheduledTaskInfo -TaskName GithubGrowth-Daily` 查看状态与下次运行时间。`scripts/dsh_delivery_prompt.txt` 是作者内部用于把当日简报投递到 DSH 的提示词，可忽略，不参与采集。

## 架构与测试

```
src/cli.mjs                   CLI 入口：snapshot / report / daily / status / experiment
src/lib/github.mjs            Node fetch 客户端：Bearer 鉴权、超时、GET 重试一次、错误映射与脱敏、分页
src/lib/secrets.mjs           secrets 解析（参数 / 环境变量 / 本地文件）与加载
src/lib/snapshot.mjs          采集、独立状态记录、原子写、多口径对比、隔日/同日快照
src/lib/report.mjs            中文简报、流量/失败聚合、Markdown 转义、下一步实验
src/lib/experiments.mjs       experiments.jsonl 校验、7 天窗口与观察值计算
src/lib/pipeline.mjs          daily 流程与 logs/last_run.json
src/lib/status.mjs            本地状态读取与格式化
src/lib/util.mjs              日期（Asia/Shanghai）、原子写、脱敏、并发控制
scripts/daily.mjs             定时任务入口（环境变量驱动）
scripts/demo.mjs              离线合成示例生成器（npm run demo）
scripts/register_task.ps1     Windows 任务计划程序注册脚本
scripts/dsh_delivery_prompt.txt  作者内部的 DSH 投递提示词（可选）
secrets.example.json          占位凭证模板
docs/EXAMPLE_REPORT.md        当前代码对合成数据生成的示例简报（首行标注“示例数据”）
docs/INTERNAL_NOTES.md        作者本机部署备注（可选读）
baseline/                     作者历史基线留档；history_baseline.json 是程序读取的基线
tests/                        离线测试：夹具 + 127.0.0.1 回环集成测试
.github/workflows/ci.yml      CI：Node 20 / 22 / 24 矩阵，permissions: contents: read，npm test
```

当前测试：**35 个**（`node --test`），全部在本地离线运行，不访问真实 GitHub、不读取真实 secrets、不写入项目目录（只写系统临时目录并在结束时清理）。覆盖客户端鉴权头/错误映射/脱敏/超时/重试/分页；仅统计自有非 fork 仓库；真实 0 与失败 null 的区分；核心失败保留旧快照并写 `totals: null`；同日多快照与跨日多口径；静默日检测；workflow 最新 run 与历史失败分离（已恢复不进入下一步、恢复日不判静默、复跑判静默）；7 天窗口（`Asia/Shanghai` 事件日、UTC 流量桶、窗口边界、partial/unavailable）；实验 JSONL 校验；secrets 解析优先级与环境变量 token；CLI 通过 `127.0.0.1` 回环 stub 的端到端与 token 不落盘；[docs/EXAMPLE_REPORT.md](docs/EXAMPLE_REPORT.md) 与当前代码输出一致；CI 配置与示例文件形状。

贡献前请先运行：

```bash
npm test
npm run demo -- --check docs/EXAMPLE_REPORT.md   # 改了报告输出后重新生成：npm run demo -- --write docs/EXAMPLE_REPORT.md
```

## 边界与常见问题

- **为什么第一次运行没有历史基线？** `baseline/history_baseline.json` 是作者 2026-12-22 的起点，不是你的。改写成自己的起点或删除即可；没有基线时核心表显示“—（无基线）”。
- **为什么 Traffic 有延迟、数值会回退？** GitHub 的 Traffic API 返回近 14 天窗口且通常滞后 1–2 天；滚动窗口里旧日数据滑出时合计会下降，这是数据源口径，不是工具把失败当成了 0。
- **为什么 stargazer 明细是 403 / partial？** GitHub 自 2026-07 起把 stargazer 列表限制给仓库管理员/协作者；Traffic 也需要 push 或 `Administration: Read` 权限。此时基础 Stars/Forks 仍会从仓库清单正常统计，明细部分标为不可用。
- **会暴露我的 token 吗？** 不会进入快照、报告或日志；但 `data/` 与 `outbox/` 含仓库名、描述、stargazer 登录名等信息，公开分享前请自行检查。
- **时区能改吗？** 当前日期/事件归因固定为 `Asia/Shanghai`（UTC+8），流量按 GitHub 返回的 UTC 日桶求和。

## 许可证

[MIT](LICENSE) © 2026 uppercrusteve
