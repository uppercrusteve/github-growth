# 作者本机部署备注（可选读）

> 这些是项目最初在作者 Windows 机器上运行时的内部记录，普通用户按 [README](../README.md) 的通用说明使用即可。这里只保留事实备忘，不含任何 token；没有路径依赖的部署细节已移到 README。

## 原始目录与凭证

- 原始运行目录：`E:\codingspace\github-growth`（旧版本地副本），Node 为 `C:\Program Files\nodejs\node.exe`（v24.16.0）。该目录里的计划任务仍指向它自己的 `scripts\daily.mjs`，不受本仓库后续改动影响。
- 原始凭证文件：`E:\codingspace\repo-steward\secrets.local.json`，仅只读使用其中 `github_token`、`git_token` 两个键（同一文件里还有与本案无关的字段被忽略）。token 只在内存和 `Authorization: Bearer` 请求头里，不出现在 `data/`、`outbox/`、`logs/`，也不作为命令行参数。
- 两个键的分工：`github_token` 用于 `/user`、`/user/repos`（自有仓库清单、Stars/Forks/open issues）、releases、Actions、fork 明细；`git_token` 用于 Traffic 四个端点与带 `star+json` 的 stargazer 明细。原始部署时 `github_token` 调 stargazer 接口返回 `403 Resource not accessible by personal access token`，而 `git_token` 可以读取 `starred_at`；两者属于同一所有者账号。快照 `tokens_used` 只记录这两个标签，不含密钥。
- 新版本的 secrets 解析默认只看 `--secrets`、`GITHUB_GROWTH_SECRETS`、项目根 `secrets.local.json` 或成对的环境变量 token；不再默认指向项目外的 `repo-steward`。如果要把新版本同步回原始目录并继续读取旧的共享文件，请设置 `GITHUB_GROWTH_LEGACY_SHARED_SECRETS=1`，或把凭证复制为项目根 `secrets.local.json`，或设置 `GITHUB_GROWTH_SECRETS`。
- 原始共享密钥文件带 UTF-8 BOM，`util.readTextFile` 会去掉 BOM；`tests/helpers.mjs` 也故意用带 BOM 的夹具覆盖这一点。

## 历史基线

- 作者账号 2026-12-22 的起点：48 个自有非 fork 仓库，合计 5 stars / 2 forks（原始基线文件 `history_baseline.json`：`total_stars: 5`、`total_forks: 2`、`total_repos: 48`）。
- `baseline/github_baseline_2026-12-22.json` 是原始工作文件 `work/github_baseline_2026-12-22.json` 的副本，SHA-256：`FC3D0B54F13B0656CE23357C8D99D9D11F0A26B2D6D3AB76F0E3CED944DCA7F1`（原始工作文件为 UTF-16LE 带 BOM）。
- 程序读取的是规范化后的 `baseline/history_baseline.json`（UTF-8）；`baseline/first_report_2026-12-22.md` 是该起点的首份简报留档，格式可能早于当前版本。新用户请替换为自己的基线或删除 `history_baseline.json`。

## 原计划任务与 DSH 投递

- `scripts/register_task.ps1`（纯 ASCII）注册 `GithubGrowth-Daily`：每日 09:05（作者机器本地时区 Asia/Shanghai），执行 `C:\Program Files\nodejs\node.exe "E:\codingspace\github-growth\scripts\daily.mjs"`，工作目录 `E:\codingspace\github-growth`；`-Uninstall` 移除，`-Time` / `-TaskName` 覆盖。注册后核对 `Get-ScheduledTask` 的 `State` 与 `Get-ScheduledTaskInfo` 的 `NextRunTime`。
- `scripts/daily.mjs` 调用 `runDaily`，写 `logs/last_run.json` 与 `logs/daily-<date>.log`（不含 token），并在 stdout 打印一行状态；退出码口径见 README。
- `scripts/dsh_delivery_prompt.txt` 是交给 DSH 定时投递的提示词：它只读取 `E:\codingspace\github-growth\outbox\<date>.md` 并原样投递，不重新采集、不访问 GitHub、不改文件、不读取或打印 `secrets.local.json`。本仓库自己不创建 DSH schedule；这是作者环境专用流程，可忽略。
- 原始版本有一条保存 `logs/last_run.json` 与每日日志的计划任务；本仓库的改动不会修改或重建该任务。

## 本次开源整理时确认过的实现事实

- 采集只用 `GET`；report 命令只读本地快照与 `experiments.jsonl`，不访问网络、不需要 secrets。
- `normalizeReleases` 单页取最近 100 条；`normalizeRuns` 单页取最近 100 条 runs；`collectStargazers` 最多 10 页 × 100；`collectForks` 最多 5 页 × 100；`/user/repos` 最多 10 页 × 100。超出时快照里有 `truncated` / `count_truncated` 标记或事实上被截断。
- `fetch` 只对 GET 做一次重试；失败原因分类为 `unauthorized / forbidden / not_found / rate_limited / server_error / timeout / network` 等，并在错误文本中脱敏。
- 报告中的“历史基线是 <date> 的 <stars> / <forks>”取自当前加载的 `baseline/history_baseline.json`，不再写死作者的数字；`docs/EXAMPLE_REPORT.md` 由 `scripts/demo.mjs` 对合成夹具离线生成并用测试校验与当前输出一致。
