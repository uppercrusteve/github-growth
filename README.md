# github-growth · Stars / Forks 增长指标账本

自有非 fork 仓库的每日增长账本：Stars、Forks、open issues、pushed_at、releases、Actions 失败项，以及 GitHub Traffic（views / clones / referrers / popular paths）。每日生成一份短而可行动的中文简报，无变化日不重复灌水。

运行时：仅 Node.js 内置模块（本机 `C:\Program Files\nodejs\node.exe`，v24.16.0；要求 Node ≥ 20）。不使用 Python，不依赖第三方包。

## 快速命令

在 `E:\codingspace\github-growth` 下：

```powershell
$node = "C:\Program Files\nodejs\node.exe"
& $node src/cli.mjs snapshot --date 2026-12-22   # 采集 -> data/2026-12-22.json（原子写）
& $node src/cli.mjs report   --date 2026-12-22   # 生成 -> outbox/2026-12-22.md（原子写）
& $node src/cli.mjs daily                          # snapshot + report + logs/last_run.json（计划任务入口）
& $node src/cli.mjs status [--json]                # 本地状态，不访问网络
& $node src/cli.mjs experiment add --repo jd-qiandao-skill --action "README 首屏加演示截图" --hypothesis "首屏演示提升 views→star 转化" --metric stars --window 7
& $node src/cli.mjs experiment list
& $node --test "tests/*.test.mjs"
```

`--date` 为 Asia/Shanghai 日历日；`--root DIR` 覆盖项目根（测试用）；`--secrets FILE` 覆盖凭证文件；`--api-base URL` 仅测试时指向回环 stub。`snapshot` 退出码：0 成功（含部分 API 缺口），2 核心采集失败；`report`：0 成功，3 今日无成功快照（仍写出明确的失败简报）；`daily`：0 成功/部分缺口，2 核心采集失败，3 报告写入失败，1 意外错误。

## 凭证与安全

- 只读 `E:\codingspace\repo-steward\secrets.local.json`：`github_token` 用于 `/user`、`/user/repos`（自有仓库清单、Stars/Forks/open issues）、releases、Actions、forks 明细；`git_token` 用于 Traffic 四个端点与 stargazer 明细。
- 原因：本机 `github_token` 调 `/repos/{owner}/{repo}/stargazers`（含 `star+json`）返回 403 `Resource not accessible by personal access token`；`git_token` 可读取 `starred_at`。两者都属于同一所有者账号。快照的 `tokens_used` 字段记录了这个分工，只有标签没有密钥。
- token 只存在于内存和 `Authorization: Bearer` 请求头；不打印、不写 argv、不写入 data/outbox/logs。错误信息经 `redact()` 去除 token 原文与 `github_pat_*` 形状的串。
- 只统计 `/user` 返回的登录名自己拥有且 `fork === false` 的仓库；他人的仓库、fork 仓库（即使有 star）都不计入。清单口径是 `github_token` 可见范围；当前为 48 个公开自有非 fork 仓库，与历史基线 48 个、合计 5 stars / 2 forks 一致。
- 不修改 `E:\codingspace\repo-steward\**` 或 `D:\nightshift\**`；基线文件只读复制进 `baseline/`。

## 指标口径

| 指标 | 来源 | 口径与限制 |
|---|---|---|
| Stars / Forks / open issues / pushed_at / releases / workflows / Actions | `github_token` | 仅自有非 fork 仓库合计。`open_issues_count` 含 PR。每个仓库保存 releases（最新 tag/计数）、workflows 清单（名称/路径/state）、Actions 运行状态：`latest_by_workflow` 记录每个 workflow 的最新 run（判定是否仍失败的唯一依据），`failed_runs` 只是快照前 14 天内的历史失败日志（用于近 7 天计数）。简报对每个 workflow 分开判断：最新 run 仍是 `failure/timed_out/startup_failure` → “待修复”；历史失败后已有更新的 `success` → “已恢复（最近 success 时间；7 天历史失败 N 次）”，且不进入下一步修复；其他最新状态（如 cancelled/in_progress）或无法确认最新状态时不冒充“待修复”。 |
| views / clones | `git_token` | GitHub Traffic 近 14 天滚动窗口（含每日 UTC 日桶），不是单日数据，通常滞后 1–2 天。 |
| referrers / popular paths | `git_token` | 正确端点为 `/traffic/popular/referrers` 与 `/traffic/popular/paths`。旧写法 `/traffic/referrers` 不是 GitHub REST 端点，会返回 404（此前调查中的 404 即此原因）；本工具已改用 `popular/referrers`。 |
| 新 stargazer / 新 fork | 明细差集 | 当前快照明细与前一快照明细的集合差；stargazer 的时间取 `starred_at`，fork 的时间取 fork 仓库 `created_at`。明细 API 失败时标记 partial/unavailable，不声称“无新增”。 |
| 7 天实验归因 | `experiments.jsonl` + 快照 | 星标/fork 按事件真实时间换算到 Asia/Shanghai 日；views/clones 按 UTC 日桶落窗求和。仅窗口内观察值，不代表因果；流量滞后 1–2 天。 |

### 失败不写假 0

- 每个子 API（releases、actions、stargazers、forks_list、traffic.views/clones/referrers/popular_paths）独立保存 `status: ok | partial | unavailable | error`、`http_status`、`error_kind`、`message`。失败时数值字段为 `null`，不会变成 `0`；真正的 0（如 `status: ok, count: 0`）正常保留。
- 核心失败（`github_token` 401/网络、仓库清单失败）时：不写 `data/<date>.json`，已存在的当日成功快照不被覆盖；失败记录写到 `data/failed/<UTC时间>-<pid>.json`，其中 `totals: null`。`report` 会写出“数据不可用（不使用 0 替代）”的简报。
- 部分仓库/流量 API 失败：快照 `status: "partial"`，`errors` 列出每个失败 scope；简报“数据缺口”逐项列出 HTTP 状态与原因，流量合计注明“可读取 x/n 个仓库”。
- 快照顶层 `status`：`ok`（无 API 失败）或 `partial`（有失败但清单有效）。

### 多口径对比

每日 `data/<date>.json` 是当日最新成功快照，原子替换；其中保留：

- `day_first`：当日首次快照摘要（后续运行不被覆盖）。
- `comparisons.vs_day_first`：对当日首次快照的 stars/forks/repos 增量；当日首份时为 `null`，简报显示“—（当日首份）”。
- `comparisons.vs_prev_snapshot`：对前一次成功快照（同日更早，或前一日的最后一份）的增量；首次运行显示“—（首次运行）”。
- `comparisons.vs_history_baseline`：对历史基线（`baseline/history_baseline.json`：2026-12-22，5 stars / 2 forks / 48 repos）的增量。
- `changes.quiet`：与前一快照相比 stars/forks、流量指纹、Actions 指纹（含每个 workflow 的最新 conclusion 与历史失败记录）、数据缺口指纹均持平 → `true`。因此 workflow 从 failure 变为 success 的恢复日一定会展开 Actions 段。无变化日简报只保留指标表、一行“较前一快照无变化”、Actions 待办/已恢复一行摘要、实验窗口观察与最多 3 个下一步实验，不重复流量 Top/增长来源。
- `baseline/github_baseline_2026-12-22.json` 是 `work/github_baseline_2026-12-22.json` 的逐字节副本（SHA-256 `FC3D0B54F13B0656CE23357C8D99D9D11F0A26B2D6D3AB76F0E3CED944DCA7F1`，UTF-16LE 带 BOM）；工具读取规范化后的 `baseline/history_baseline.json`。

## 实验记录与 7 天窗口

`experiments.jsonl` 每行一个 JSON：

```json
{"id":"exp-20261222-ab12cd","date":"2026-12-22","repo":"jd-qiandao-skill","action":"README 首屏增加演示截图与 30 秒安装命令","hypothesis":"首屏演示提升 views→star 转化","metric":"stars","window_days":7,"notes":"","created_at":"2026-12-22T09:30:00+08:00"}
```

`repo` 可为仓库名/`owner/name`，或 `all` 表示全部仓库。`metric` 取 `stars | forks | stars+forks | views | clones | views+clones | all`（记录声明用；报告总会展示四个观察值）。窗口为 `[date, date+window_days)`，默认 7 天。报告展示处于窗口内、7 天内结束或 7 天内开始的实验：观察中显示“第 n/7 天”，结束时显示完整窗口；不可用值显示“—（不可用）”或“n（部分）”。

## 简报结构

`outbox/<date>.md`：核心指标表（当前值 / 较前一快照 / 较当日首次快照 / 较历史基线）→ 增长来源（新 stargazer、新 fork、新 Release；首份快照展示已知外部 stargazer/forks）→ 流量 Top（views/clones、来源、热门路径）→ Actions 状态（按每个 workflow 最新 run 判定：待修复 / 已恢复（最近 success 时间；7 天历史失败 N 次）/ 其他 / 待确认）→ 数据缺口（若有）→ 7 天实验窗口归因 → 下一步增长实验（最多 3 个，数据驱动：仅当有 workflow 最新 run 仍失败时才建议修复；再做最高浏览仓库的 README 转化实验、跟 fork 者对话；流量不可用时提示先修权限）→ 口径。无变化日只保留核心表、一行“较前一快照无变化”、一行 Actions 待办或已恢复摘要、实验与下一步。所有 API 文本经 `mdSafe()` 转义后才进入 Markdown。

## 计划任务与 DSH 投递

- `scripts/register_task.ps1`（纯 ASCII）注册 `GithubGrowth-Daily`：每日 09:05（系统本地时区 Asia/Shanghai），执行 `C:\Program Files\nodejs\node.exe "E:\codingspace\github-growth\scripts\daily.mjs"`，工作目录 `E:\codingspace\github-growth`；`-Uninstall` 可移除，`-Time`/`-TaskName` 可覆盖。注册后核对 `Get-ScheduledTask` 的 `State` 与 `Get-ScheduledTaskInfo` 的 `NextRunTime`。
- `scripts/daily.mjs`：调用 `runDaily`，写 `logs/last_run.json` 与 `logs/daily-<date>.log`（均不含 token）。
- `scripts/dsh_delivery_prompt.txt`：交给 lead 创建 DSH 定时投递；投递只读 `outbox/<date>.md`，不重新采集、不访问 GitHub、不改文件。本仓库不创建 DSH schedule。

## 目录

```
src/cli.mjs                  CLI: snapshot / report / daily / status / experiment
src/lib/github.mjs           Node fetch 客户端、超时/重试、错误脱敏
src/lib/secrets.mjs          只读加载 secrets.local.json（BOM 容错）
src/lib/snapshot.mjs         采集、状态/失败记录、原子写、多口径对比
src/lib/report.mjs           中文简报、流量/失败聚合、下一步实验
src/lib/experiments.mjs      JSONL 校验与 7 天窗口归因
src/lib/status.mjs           本地状态
src/lib/pipeline.mjs         daily 流程与日志
scripts/daily.mjs            计划任务入口
scripts/register_task.ps1    ASCII PowerShell 注册脚本
scripts/dsh_delivery_prompt.txt
baseline/                    历史基线原件 + 规范化基线
data/                        成功快照 data/<date>.json；失败 data/failed/*.json
outbox/                      中文简报 outbox/<date>.md
experiments.jsonl            增长实验台账
logs/                        last_run.json 与每日运行日志
tests/                       25 个 fixture 单测/回环集成测试，不访问真实网络
```

## 测试

`& "C:\Program Files\nodejs\node.exe" --test "tests/*.test.mjs"`。覆盖：客户端鉴权头/错误映射/脱敏/超时/重试/分页；仅统计自有非 fork；真实 0 与失败 null 区分；核心失败保留旧快照并写 `totals:null`；同日多快照与跨日多口径；空静日检测；部分缺口报告、增长报告、失败报告、Markdown 注入转义；**workflow 最新 run 与历史失败分离（latest=failure 才待修复；历史失败后有更新 success 标已恢复且不进入下一步；恢复日不判静默；恢复后的相同复跑判静默并只显示已恢复摘要；全部恢复后下一步只剩真实增长实验）**；7 天窗口（Asia/Shanghai 事件日、UTC 流量桶、窗口边界、partial/unavailable）；实验 JSONL 校验；CLI 通过 `127.0.0.1` 回环 stub 端到端（含 `daily.mjs` 失败退出码 2 与 token 不落盘检查）。测试不读取真实 secrets 文件。
