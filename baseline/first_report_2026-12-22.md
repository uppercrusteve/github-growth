# GitHub 增长简报 · 2026-12-22

## 核心指标

| 指标 | 当前 | 较前一快照 | 较当日首次快照 | 较历史基线 5 / 2 |
|---|---:|---:|---:|---:|
| Stars | 5 | —（首次运行） | —（当日首份） | 0 |
| Forks | 2 | —（首次运行） | —（当日首份） | 0 |

- 快照：2026-12-22T03:09:26+08:00 · 状态：完整
- 自有非 fork 仓库：48 个，较基线 0 · Open issues（API 计数，含 PR）：47
- 口径：Stars / Forks 为自有非 fork 仓库合计；历史基线是 2026-12-22 的 5 / 2。

## 增长来源
- 首次快照，无更早快照可比。已知外部 stargazers 2 位：jd-qiandao-skill/Hcczz（2026-11-26）；jd-qiandao-skill/zxc173123（2026-12-20）；外部 forks 2 个：yuztcn/jd-qiandao-skill（2026-12-13）；kingyuoo/jd-qiandao-skill（2026-12-12）。

## 流量 Top（GitHub Traffic，近 14 天滚动窗口）
- Views 合计：103 次 / 66 unique（unique 为仓库加总，跨仓库未去重）（48/48 个仓库）
  - 仓库 Top：jd-qiandao-skill 75（41 unique）；-sansheng-liubu-DSH-agent- 12（9 unique）；doneproof 2（2 unique）
- Clones 合计：660 次 / 428 unique（unique 为仓库加总，跨仓库未去重）（48/48 个仓库）
  - 仓库 Top：uppercrusteve 258（111 unique）；lottery-log 51（10 unique）；jd-qiandao-skill 31（31 unique）
- 来源 Top：github.com 39（28 unique）；Bing 4（3 unique）；Google 3（3 unique）
- 热门路径 Top：jd-qiandao-skill · Overview 61（39 unique）；-sansheng-liubu-DSH-agent- · Overview 9（8 unique）；jd-qiandao-skill · /blob/main/examples/playwright-profile.mcp.json 3（1 unique）

## Actions 失败（近 7 天）
- lottery-log › fetch-draws：12 次失败，最近 2026-12-21 10:10 UTC（failure） [日志](https://github.com/uppercrusteve/lottery-log/actions/runs/50777325757)
- uppercrusteve › stats：4 次失败，最近 2026-12-21 07:29 UTC（failure） [日志](https://github.com/uppercrusteve/uppercrusteve/actions/runs/50751660873)
- uppercrusteve › skill-radar：4 次失败，最近 2026-12-21 01:18 UTC（failure） [日志](https://github.com/uppercrusteve/uppercrusteve/actions/runs/50706558469)
- vinewatch › ci：1 次失败，最近 2026-12-21 18:35 UTC（failure） [日志](https://github.com/uppercrusteve/vinewatch/actions/runs/50870766928)

## 7 天实验窗口归因（观察值，非因果）
暂无登记实验。把增长动作写入 experiments.jsonl 后，这里按 7 天窗口展示 stars / forks / views / clones 观察值。

## 下一步增长实验（最多 3 个）

1. 修复 lottery-log › fetch-draws：近 7 天失败 12 次（[最近日志](https://github.com/uppercrusteve/lottery-log/actions/runs/50777325757)），失败状态会削弱新访客信任；7 天后检查该 workflow 失败次数是否归零、仓库 views 是否回升。
2. 给 jd-qiandao-skill 做 README 首屏转化实验：近 14 天 75 次 views / 41 unique，外部 stargazer 合计 2 位；首屏加一张效果截图 + 30 秒安装命令。7 天后对比该仓库新增 stars 与 views→star 转化（实验前 views=75）。
3. 跟 fork 者对话：jd-qiandao-skill 有 2 个外部 fork（yuztcn、kingyuoo）；邀请他们提一条真实使用反馈或 PR，并把问题写进 README FAQ。7 天后看该仓库新增 stars、views 与 referrers 是否出现新来源。

---
口径：流量为 GitHub Traffic 近 14 天滚动窗口（git_token）；stargazer 身份/时间来自 git_token 的 starred_at；新 stargazer/fork 为与前一快照的明细差集；实验窗口是观察值，不代表因果。
