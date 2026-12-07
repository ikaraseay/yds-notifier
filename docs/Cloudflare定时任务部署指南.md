# 部署 Cloudflare 定时任务

订阅站点 `meonotifier-site` 和调度 Worker `meonotifier-scheduler` 分开部署。调度 Worker 本身不跑抓取，只负责「到点叫醒 GitHub Actions」：Cloudflare Cron Triggers 触发后调用 GitHub 的 `workflow_dispatch` 接口，实际抓取与发信仍在 GitHub Actions 中完成。

这样做的原因：GitHub Actions 自带的 `schedule:` 触发会排队，实测延迟 5～30 分钟，研电赛通知对时效敏感；改由 Cloudflare 计时后，实测派发后十几秒就开始执行。整套方案在 Workers **免费版**即可运行，不需要 Containers，也不需要 Workers Paid。

| 任务 | UTC Cron | 北京时间 |
|---|---|---|
| 研电赛抓取与推送 | `0 2,12 * * *` | 每天 10:00、20:00 |
| 网站组试抓与监控 | `7,22,37,52 * * * *` | 每小时第 07、22、37、52 分钟 |

免费版每个账号最多 5 个 Cron Trigger，本项目只用 2 个。Cron 配置变更最多可能需要 15 分钟传播。

## 准备

1. 站点 Worker 沿用现有部署方式（见 [Cloudflare 自动部署指南](Cloudflare自动部署指南.md)）。
2. 准备一个对 `ikaraseay/yds-notifier` 有 **Actions: Read and write** 权限的 GitHub 凭证。推荐 fine-grained PAT（仓库级、仅 Actions 权限）。也可直接用本机 `gh auth token` 的令牌，部署完按 [轮换令牌](#轮换令牌) 换成专用 PAT。
3. 若 GitHub 工作流仍走 `schedule:` 触发，切换时需要在仓库变量里设置 `NOTIFIER_SCHEDULER=cloudflare`，让 GitHub 自己的定时让位，避免同一轮跑两次。

## 部署与切换

在仓库根目录执行。Wrangler 会按 `scheduler/wrangler.toml` 注册两个 Cron 触发器。

```bash
npx -y wrangler@4.171.0 login
npx -y wrangler@4.171.0 deploy --config scheduler/wrangler.toml
npx -y wrangler@4.171.0 secret put GITHUB_TOKEN --config scheduler/wrangler.toml
```

`GITHUB_TOKEN` 从标准输入写入，不要留在命令行或日志里：

```bash
gh auth token | npx -y wrangler@4.171.0 secret put GITHUB_TOKEN --config scheduler/wrangler.toml
```

在 Dashboard 打开 **Workers & Pages → meonotifier-scheduler → Settings → Triggers**，确认两个 Cron 与上表一致。在 GitHub 的 **Settings → Secrets and variables → Actions → Variables** 设置仓库变量 `NOTIFIER_SCHEDULER=cloudflare`。GitHub 的定时触发会跳过执行，手动触发（`workflow_dispatch`）仍可用；Cloudflare 派发的正是 `workflow_dispatch`，因此照常执行。

站点 Worker 与调度 Worker 都不需要额外绑定，状态仍读写同一个 R2 桶。

## 验证

先确认 Worker 存活，再手动派发一轮：

```bash
curl -fsS "https://meonotifier-scheduler.<子域>.workers.dev/health"
npx -y wrangler@4.171.0 tail --config scheduler/wrangler.toml
```

在 **Observability → Logs** 里可以看到每次 Cron 触发和派发结果。GitHub 侧用 `gh run list --event workflow_dispatch` 确认出现了新的运行记录，时间点应与 Cron 时刻一致（允许 GitHub 排队造成的秒级偏差）。

## 轮换令牌

`GITHUB_TOKEN` 建议使用只含本仓库 Actions 权限的 fine-grained PAT：

1. GitHub → Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token。
2. Repository access 只选 `yds-notifier`，Permissions 只勾 `Actions: Read and write`。
3. 生成后用 `wrangler secret put GITHUB_TOKEN --config scheduler/wrangler.toml` 覆盖旧值。

轮换期间不需要停服：Cron 触发失败会在 Worker 日志里留下 `派发 … 失败`，更新 Secret 后下一轮自动恢复。

## 切回 GitHub

删除仓库变量 `NOTIFIER_SCHEDULER`，GitHub 的 `schedule:` 触发会重新接管，Cloudflare 派发与 GitHub 定时将同时存在（同一轮跑两次，R2 去重状态会挡掉重复推送，但不建议长期这样）。彻底停用 Cloudflare 调度可执行 `npx -y wrangler@4.171.0 delete --config scheduler/wrangler.toml`，删除前先确认 GitHub 定时已恢复。
