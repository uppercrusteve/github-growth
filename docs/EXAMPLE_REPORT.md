> **示例数据**：以下内容由 `npm run demo`（`scripts/demo.mjs`）使用内置合成夹具离线运行当前版本的简报生成器得到。账号 `ownerA`、仓库 `alpha` / `beta` / `profile`、用户 `alice` / `bob` / `dave` / `carol` / `erin` 与所有数值均为虚构示例，仅用于展示输出格式，不代表任何真实账号的数据。

# GitHub 增长简报 · 2026-12-22

## 核心指标

| 指标 | 当前 | 较前一快照 | 较当日首次快照 | 较历史基线 2 / 1 |
|---|---:|---:|---:|---:|
| Stars | 4 | +1 | —（当日首份） | +2 |
| Forks | 2 | +1 | —（当日首份） | +1 |

- 快照：2026-12-22T09:05:00+08:00 · 状态：部分可用（2 项 API 读取失败）
- 自有非 fork 仓库：3 个，较基线 0 · Open issues（API 计数，含 PR）：2
- 口径：Stars / Forks 为自有非 fork 仓库合计；历史基线是 2026-12-20 的 2 / 1。

## 增长来源
- 新 stargazer 1 位：alpha/dave（2026-12-21）
- 新 fork 1 个：erin/alpha
- 新 Release：alpha v1.1.0（2026-12-21） [发布页](https://github.com/ownerA/alpha/releases/tag/v1.1.0)

## 流量 Top（GitHub Traffic，近 14 天滚动窗口）
- Views 合计：80 次 / 41 unique（unique 为仓库加总，跨仓库未去重）（可读取 2/3 个仓库，1 个不可用）
  - 仓库 Top：alpha 80（41 unique）
- Clones 合计：7 次 / 6 unique（unique 为仓库加总，跨仓库未去重）（可读取 2/3 个仓库，1 个不可用）
  - 仓库 Top：alpha 7（6 unique）
- 来源 Top：github.com 20（12 unique）；Baidu 2（2 unique）
- 热门路径 Top：alpha · Overview 30（20 unique）

## Actions 状态（按每个 workflow 的最新 run 判定）
**待修复（最新 run 仍失败）**
- 待修复：profile › stats — 最新 run 为 failure（2026-12-21 07:29 UTC）；近 7 天历史失败 1 次 [最新失败日志](https://github.com/ownerA/profile/actions/runs/50751660873)


## 数据缺口（2 项 API 读取失败，未按 0 计）
- 流量 views：1 项不可用 — HTTP 404，not\_found：Not Found（ownerA/beta）
- 流量 clones：1 项不可用 — HTTP 403，forbidden：Resource not accessible by personal access token（ownerA/beta）

## 7 天实验窗口归因（观察值，非因果）
- `exp-20261221-readme` · 2026-12-21 · alpha · 观察中 第 2/7 天 · 窗口 2026-12-21 → 2026-12-27
  - 动作：README 首屏加入演示截图与 30 秒安装命令
  - 假设：首屏演示能提升 views 到 stars 的转化
  - 窗口内观察（至 2026-12-23 不含）：stars 2 · forks 1 · views 5 · clones 3

## 下一步增长实验（最多 3 个）

1. 修复 profile › stats：最新 run 仍为 failure（2026-12-21 07:29 UTC；近 7 天历史失败 1 次）（[最新失败日志](https://github.com/ownerA/profile/actions/runs/50751660873)）。先让该 workflow 的最新 run 变为 success，再观察仓库 views 是否回升；已恢复的历史失败不重复列入。
2. 给 alpha 做 README 首屏转化实验：近 14 天 80 次 views / 41 unique，外部 stargazer 合计 3 位；首屏加一张效果截图 + 30 秒安装命令。7 天后对比该仓库新增 stars 与 views→star 转化（实验前 views=80）。
3. 跟 fork 者对话：alpha 有 2 个外部 fork（carol、erin）；邀请他们提一条真实使用反馈或 PR，并把问题写进 README FAQ。7 天后看该仓库新增 stars、views 与 referrers 是否出现新来源。

---
口径：流量为 GitHub Traffic 近 14 天滚动窗口（git_token）；stargazer 身份/时间来自 git_token 的 starred_at；新 stargazer/fork 为与前一快照的明细差集；实验窗口是观察值，不代表因果。
