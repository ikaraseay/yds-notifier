# 部署 Cloudflare 定时任务

订阅站点 `yds-unsubscribe` 和调度 Worker `meonotifier-scheduler` 分开部署。Cron Triggers 启动容器，容器直接执行现有 Python 任务。网站组继续通过站点 Worker 保存结果和投递通知，研电赛继续读写 R2 去重状态。

| 任务 | UTC Cron | 北京时间 |
|---|---|---|
| 研电赛抓取与推送 | `0 2,12 * * *` | 每天 10:00、20:00 |
| 网站组试抓与监控 | `7,22,37,52 * * * *` | 每小时第 07、22、37、52 分钟 |

网站组有待试抓的网址会在下一轮处理。已启用的网址仍按原规则每 6 小时检查更新。Cron 配置变更最多可能需要 15 分钟传播。容器日志会记录启动与任务结果，两项任务分别防止重叠运行。

## 准备

1. Cloudflare 账户开通 [Workers Paid 和 Containers](https://developers.cloudflare.com/containers/pricing/)。部署机器需要运行 Docker，使用 Node.js 22.12 或更高版本。站点 Worker 沿用现有部署方式。
2. 确认研电赛使用的 R2 桶和前缀。已有 R2 状态直接沿用。仍由 GitHub 回写 JSON 的部署，需要在切换时等待运行中的任务结束，再用 `bash scripts/r2-enable.sh --no-secrets` 从最新状态建立 R2 基线。容器在找不到远端 `seen.json` 时会中止。
3. 在仓库根目录创建 `.env.cron`，按现有部署填入下列运行配置。文件受 Git 忽略，内容通过标准输入写入调度 Worker 的 Secret。

| 用途 | `.env.cron` 中的配置 |
|---|---|
| 站点和通知组接口 | `WORKERS_DEV_URL`（站点 Worker 地址）、`CUSTOM_DOMAIN`（有自定义域时）、`SUBSCRIBE_API_TOKEN`、`GROUP_RUNNER_TOKEN`（站点已设置专用令牌时） |
| R2 | `STATE_BACKEND=r2`、`CLOUDFLARE_ACCOUNT_ID`、`CLOUDFLARE_API_TOKEN`（状态桶读写权限）、`R2_BUCKET`、`R2_PREFIX` |
| 研电赛发信 | `UNSUB_SECRET`、`MAIL_FROM_ADDRESS`、`RESEND_API_KEY`。如果现有部署用 SMTP，沿用 `MAIL_PROVIDER=smtp` 和原有 `SMTP_*` 配置。`MAIL_FROM_NAME`、`MAIL_TO`、`REPLY_TO` 按原部署填写 |
| 可选能力 | 原有的 `AI_*`、`HEARTBEAT_URL`、`ALERT_WEBHOOK_URL`、`SERVERCHAN_SENDKEY`、`REPO_URL` 等。变量清单见 `.env.example` |

`UNSUB_SECRET`、`SUBSCRIBE_API_TOKEN` 和专用 `GROUP_RUNNER_TOKEN` 与站点 Worker 对应配置一致。有自定义地址覆盖时也复制 `PUBLIC_BASE_URL`、`UNSUB_URL`、`SUBSCRIBE_API_URL` 或 `NOTICES_API_URL` 的现有值。调度配置应使用显式值，支持 dotenv 的引号和注释。

## 部署与切换

在仓库根目录执行以下命令。Wrangler 会构建和上传镜像，按 `scheduler/wrangler.toml` 注册两个 Cron 触发器。首次部署的任务默认处于关闭状态。

```bash
npx -y wrangler@4.171.0 login
npx -y wrangler@4.171.0 deploy --config scheduler/wrangler.toml
npx -y wrangler@4.171.0 secret put RUNNER_ENV --config scheduler/wrangler.toml < .env.cron
```

在 Dashboard 打开 **Workers & Pages → meonotifier-scheduler → Settings → Triggers**，确认两个 Cron 与上表一致。发布支持切换的工作流后，在 GitHub 的 **Settings → Secrets and variables → Actions → Variables** 设置仓库变量 `NOTIFIER_SCHEDULER=cloudflare`。GitHub 定时触发会跳过执行，手动触发仍可用。确认旧任务已结束且 R2 基线就绪，再启用 Cloudflare 任务。

```bash
printf '%s' true | npx -y wrangler@4.171.0 secret put CRON_ENABLED --config scheduler/wrangler.toml
```

在 **Observability → Past Events / Logs** 查看下一次触发和容器结果，也可用 `npx -y wrangler@4.171.0 tail --config scheduler/wrangler.toml` 看实时日志。网站组设置页的「最近检查」应更新。研电赛下一轮应显示 R2 读写结果，并在成功后上报已配置的 `HEARTBEAT_URL`。

若需切回 GitHub，先将 `CRON_ENABLED` 设置为 `false` 并等待本轮结束，再删除 GitHub 仓库变量 `NOTIFIER_SCHEDULER`。研电赛使用 GitHub `normal` 模式时，应配置同一个 R2 桶和前缀。GitHub 手动 `check` 模式可用于只读排查。

## 上线前检查

先用本地容器检查研电赛采集和 R2 读取。此模式只读取和打印结果。

```bash
docker build --platform linux/amd64 -f scheduler/Dockerfile -t meonotifier-scheduler:local .
RUNNER_ENV="$(cat .env.cron)" docker run --rm --platform linux/amd64 \
  -e RUNNER_JOB=yds-check -e RUNNER_ENV meonotifier-scheduler:local
```

需要验证 Cron 路由时，运行 `npx -y wrangler@4.171.0 dev --test-scheduled --config scheduler/wrangler.toml`，再请求 `curl 'http://localhost:8787/__scheduled?cron=7,22,37,52+*+*+*+*'`。本地默认显示任务已关闭。需要实际执行网站组任务时，先用测试站点配置 `scheduler/.dev.vars` 的 `RUNNER_ENV` 与 `CRON_ENABLED=true`。
