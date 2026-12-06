<a id="readme-top"></a>

# MeoNotifier

[![通知推送][notify-shield]][notify-url]
[![Worker 校验][ci-shield]][ci-url]
[![Cloudflare Workers][cf-shield]][cf-url]
[![Python 3.11+][py-shield]][py-url]
[![TypeScript 5][ts-shield]][ts-url]
[![运行状态][live-shield]][live-url]

> 自动汇总中国研究生创新实践系列大赛的官方通知，按订阅偏好合并成一封邮件推送。
> 订阅中心跑在 Cloudflare Workers。定时任务可迁移至 Cloudflare Cron Triggers 和 Python 容器，需要 Workers Paid。完成切换前由 GitHub Actions 继续调度。配置见 [Cloudflare 定时任务部署指南](docs/Cloudflare定时任务部署指南.md)。

**在线服务**：自定义域名（见 [部署指南](docs/Cloudflare自动部署指南.md)） · **仓库**：[ikaraseay/yds-notifier][repo-url]

<details>
<summary><strong>目录</strong></summary>

<ol>
  <li><a href="#about">项目简介</a></li>
  <li><a href="#built-with">技术栈</a></li>
  <li><a href="#architecture">系统架构</a></li>
  <li><a href="#endpoints">在线服务与接口</a></li>
  <li><a href="#account">订阅与邮件</a></li>
  <li><a href="#getting-started">快速开始</a></li>
  <li><a href="#deployment">生产部署</a></li>
  <li><a href="#configuration">配置说明</a></li>
  <li><a href="#security">安全设计</a></li>
  <li><a href="#maintenance">运维与自定义</a></li>
  <li><a href="#faq">常见问题</a></li>
  <li><a href="#contributing">贡献指南</a></li>
  <li><a href="#disclaimer">数据来源与免责声明</a></li>
  <li><a href="#license">许可证</a></li>
</ol>

</details>

<p align="right">(<a href="#readme-top">返回顶部</a>)</p>

---

<a id="about"></a>

## 项目简介

赛事通知分散在多个主办方栏目与各赛事独立专区，人工刷新容易错过报名、评审与决赛节点。本项目把这件事自动化：

- **每天两轮，北京时间 10:00 与 20:00**（`cron: "0 2,12 * * *"` UTC）启动 Python 抓取列表页并与 `seen.json` 的稳定 UID 比对。上午轮扫全部数据源并负责日报，晚上轮只扫更新活跃的源。
- **AI 每 14 天批量判定 19 项赛事本年度赛程是否结束**：进行中的每轮扫，已结束的每 14 天扫一次。判定以「还有没有未来时间节点」为准，结果缓存在 `data/zones.json`；
- 新条目按「栏目 × 角色 × 赛事」过滤后合并成邮件；发布超过 14 天的条目只进归档、不推送；
- 订阅者通过 Cloudflare Worker 自助完成登录、偏好调整、查看归档与退订；每封邮件的退订链接按邮箱单独签名，附 RFC 8058 一键退订头；
- 归档 / RSS / 个人日历的数据由 Python 端通过 `/api/notices` 同步，只有内容指纹变化时才写 KV。

Python 端与 Worker 端通过少量契约耦合，共享 `UNSUB_SECRET` 与 `SUBSCRIBE_API_TOKEN` 两枚同名同值的密钥。

| 数据源 | 内容 | 抓取策略 |
|---|---|---|
| [研创网 · 研电赛专区](https://cpipc.acge.org.cn/cw/contestNews/list/6/1) | 报名 / 评审 / 决赛 | 每轮 1 页 |
| 研创网 · 各赛事专区 | 19 项可扫赛事（共 20 项，1 项无独立专区） | 每轮 1 页；按订阅者关注过滤，已结束赛事每 14 天 1 次 |
| [研创网 · 大赛通知](https://cpipc.acge.org.cn/pw/notice/list/1) | 赛程一览、年度启动、承办征集 | 每日 1 页（上午轮） |
| [研创网 · 大赛新闻](https://cpipc.acge.org.cn/pw/news/list/1) · [大赛文件](https://cpipc.acge.org.cn/pw/document/list/1) | 赛事动态、章程与材料 | 每轮 1 页；大赛文件每日 1 页（上午轮） |
| [中国电子学会 · 通知公告](https://www.cie.org.cn/list_43/) | 主办方公告 | 每日 2 页（上午轮），按关键词过滤 |

通知的人员视角、阶段矩阵与提醒规则见 [`docs/通知计划.md`](docs/通知计划.md)。

> ⚠️ **数据源站点的 `robots.txt` 明确禁止一切爬虫抓取，本项目未获授权**。
> 抓取范围、频率、当前策略与停止办法见 [数据来源与免责声明](#disclaimer)，部署前请先阅读。

<p align="right">(<a href="#readme-top">返回顶部</a>)</p>

<a id="built-with"></a>

## 技术栈

| 层 | 技术 |
|---|---|
| 抓取与发信 | Python 3.11 · requests · BeautifulSoup 4 · PyYAML · python-dotenv · Resend |
| 定时任务 | GitHub Actions，或切换至 Cloudflare Cron Triggers + Containers。研电赛北京时间 10:00 / 20:00，网站组每 15 分钟 |
| 订阅中心 | Cloudflare Workers · TypeScript · esbuild · Wrangler |
| 数据存储 | Cloudflare R2（Python 状态，默认）· Workers KV（账号 / 订阅 / 会话 / 归档）· Durable Objects（限流） |
| AI | OpenAI 兼容接口（默认 DeepSeek），用于通知分析与赛事状态判定 |
| 部署 | Cloudflare Workers Builds · Custom Domains |
| 质量门禁 | `backend.selftest` · Worker e2e · `tsc --noEmit` · Wrangler dry-run |

<p align="right">(<a href="#readme-top">返回顶部</a>)</p>

<a id="architecture"></a>

## 系统架构

```mermaid
flowchart LR
    S1["研创网<br/>大赛通知 / 新闻 / 文件 / 研电赛专区"]
    S2["研创网 · 19 个赛事专区"]
    S3["中国电子学会 · 通知公告"]
    P["Python · GitHub Actions 或 Cloudflare Containers<br/>抓取 / 赛事状态判定 / 去重 / AI 分析 / 渲染<br/>每天 10:00 与 20:00"]
    R2[("Cloudflare R2<br/>seen / ai / pending / schedule / reminders / zones")]
    AI["OpenAI 兼容接口<br/>通知分析 + 赛事状态判定"]
    API["GET /api/list<br/>Bearer SUBSCRIBE_API_TOKEN"]
    W["Cloudflare Worker<br/>登录 / 控制台 / 归档 / RSS / 个人日历<br/>robots · llms · 名单卫生"]
    KV[("KV · SUBS")]
    DO[("Durable Object · RATE")]
    M["Resend"]
    U["订阅者邮箱"]

    S1 --> P
    S2 --> P
    S3 --> P
    P <--> R2
    P <--> AI
    P --> API --> W
    P -->|POST /api/notices 归档同步| W
    W <--> KV
    W <--> DO
    P -->|通知邮件| M
    W -->|登录链接 / 欢迎信 / 站长通知| M
    M --> U
    U -.->|登录 / 退订链接| W
```

部署链路：push 到 `main` → Workers Builds 在 `cloudflare/` 目录执行
`npm ci && npm run sync-config && npm run build` → esbuild 产出 `dist/index.js` → `npx wrangler deploy`。
`sync-config` 从 `.env` / Build variables 读取自定义域名与 KV id，写入 `wrangler.toml` 的 `AUTO-CONFIG` 区块；仓库内只保留占位符，真实值不入库。

> Workers Builds 的 Build variables 只在构建期可见；运行时配置填在 Variables and Secrets，
> Wrangler 本地调试读取 `cloudflare/.dev.vars`。

<p align="right">(<a href="#readme-top">返回顶部</a>)</p>

<a id="endpoints"></a>

## 在线服务与接口

| 路径 | 方法 | 说明 |
|---|---|---|
| `/` | GET | 订阅首页 |
| `/health` | GET / HEAD | 健康检查（`ok`） |
| `/api/count` | GET | 当前订阅数 |
| `/api/login` | POST | 发送登录邮件（同源校验 + IP / 邮箱 / 全局三重限流） |
| `/login?n=` | GET | 一次性链接：点开即完成邮箱验证与订阅确认，建档、写会话并跳转 |
| `/dashboard` | GET | 控制台：栏目 / 角色 / 关注赛事 / 频率 / 暂停 / 个人日历地址 / 注销与删除账号 |
| `/api/prefs` · `/api/logout` · `/api/delete-account` | POST | 状态变更接口，同源（CSRF）校验 |
| `/confirm?c=` · `/api/confirm/resend` | GET / POST | 存量「待确认」账号的兼容路径，主流程不经过；重发每邮箱每小时 3 次 |
| `/unsubscribe` | GET / POST | 按邮箱签名的退订确认与执行，支持 RFC 8058 One-Click |
| `/api/list` | GET | 订阅名单与偏好，Bearer 鉴权 + 限流 |
| `/archive` · `/feed.xml` | GET | 公开归档页 / RSS 2.0，支持 `?contest=` / `?audience=` |
| `/calendar.ics` | GET | 个人日历，必须带 `?email=&token=` 签名，否则 401；可叠加 `&contest=` / `&audience=` |
| `/api/notices` | POST | Python 同步通知元数据，Bearer 鉴权 |
| `/api/stats` | GET | 退订原因与降频统计，Bearer 鉴权 |
| `/groups` | GET / POST | 我的通知组、公开目录、订阅管理 |
| `/admin/groups` | GET / POST | 授权创建、审核公开、下架通知组 |
| `/admin` | GET | 管理员后台：运营概览、订阅管理、通知同步情况 |
| `/api/admin/login` · `/api/admin/logout` · `/api/admin/subscribers/remove` | POST | 后台登录、退出、移出投递名单 |
| `/api/webhooks/resend` | POST | Resend webhook（Svix 验签），清理退信 / 投诉地址 |
| `/robots.txt` · `/llms.txt` | GET / HEAD | 爬虫规则与 AI 代理说明 |
| `/favicon.svg` · `/favicon.ico` | GET / HEAD | 站点图标（内联 SVG） |

所有响应都带 `no-transform`，拒绝中间层改写响应体；HTML 页面按 CSP nonce 渲染，
归档页允许索引，控制台 / 登录 / 退订 / 个人日历等个人页面 `noindex`。

<p align="right">(<a href="#readme-top">返回顶部</a>)</p>

<a id="account"></a>

## 订阅与邮件

**登录与订阅**：填写邮箱 → 收到一封登录邮件 → 点一次链接即完成邮箱验证与订阅确认 → 进入控制台 → 收到欢迎信。
链接 15 分钟有效且一次性，会话为 `SameSite=Lax` Cookie。KV 里的同意来源记为 `magic-link` / `login-link`。

**控制台可设置**：栏目（报名参赛 / 评审与名单 / 决赛与收官 / 赛事动态）、角色（参赛学生 / 指导教师 / 培养单位 / 分赛区）、
关注赛事、频率（即时 / 日报 / 周报）与暂停到指定日期。改动在页面内暂存，最迟 5 分钟自动保存。

**邮件**：批量通知按栏目分组，HTML + 纯文本双格式，共用一套孟菲斯主题（table + 内联样式，兼容 QQ 邮箱 / 163 / Gmail，不使用 emoji）。
每条通知在同一封邮件里只显示一次，卡片上的标签标明与订阅者所选角色相符的人员。只选一个角色时，主题会带对应角色名，例如 `〔参赛学生〕`。
官网对同一篇文章做更正 / 补充 / 延期时，主题与卡片带「【更新】」标记重推。
AI 判为 `critical` 的通知走紧急快报立即送达，低价值动态在摘要里折叠。

**归档与日历**：`/archive` 提供列表与月历视图，可按赛事 / 角色筛选，节点标题链回原文；
RSS 与归档页无需登录。个人日历只认签名链接，按该用户的角色与关注赛事过滤事件；
官方赛程表写入日历，并对 `skills/yds/config.yaml` 中 `schedule.include` 指定的赛事在 T-30 / T-7 / T-3 / T-1 发提醒。

**名单卫生**：Resend webhook 验签后自动移除硬退信与投诉地址并写入抑制标记；
`/api/stats` 汇总退订原因。发信失败不写已读状态，下一轮整批重试；
紧急快报与日程提醒各有独立去重机制，失败不影响即时通知的事务边界。

| 项 | 当前行为 |
|---|---|
| 检查间隔 | 每天两轮，北京时间 10:00 / 20:00；进行中赛事每轮扫，已结束赛事每 14 天扫一次 |
| 发送窗口 | 日报 / 周报在北京时间 `digest_hour` 起的 8 小时内发出，默认从 10:00 开始 |
| 新条目窗口 | 发布超过 14 天的条目只归档、不推送（仍标记已读，历史由 `seen.json` 重建） |
| 公开内容 | 归档页、RSS 无需登录；个人日历无签名返回 401 |
| 单次成本 | 稳定状态全天约 29 次列表请求（上午 17 / 晚上 11，含 robots 探测）；已结束赛事每 14 天复扫一次，那天上午多 10 次；无新公告时不抓详情、不调 AI |

<p align="right">(<a href="#readme-top">返回顶部</a>)</p>

<a id="getting-started"></a>

## 快速开始

### 前置条件

| 项 | 要求 |
|---|---|
| Python | 3.11+ |
| Node.js | 18+（建议 20 LTS） |
| 账号 | Cloudflare（域名 NS 已托管）、Resend、GitHub |
| 域名 | 站点域名 + 已通过 Resend 验证的发件域名（二者可以不同） |

### 本地安装

```bash
git clone https://github.com/ikaraseay/yds-notifier.git
cd yds-notifier

python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
cp .env.example .env            # 填入真实值，.env 已被忽略

cd cloudflare
npm ci
cp .dev.vars.example .dev.vars
npm run dev
```

本地常用命令（回到仓库根目录）：

```bash
cd ..
.venv/bin/python -m backend.selftest      # 离线自测，不联网
.venv/bin/python -m backend --check       # 只抓取打印，不写状态、不发信
.venv/bin/python -m backend --dry-run     # 完整流程，不发信、不写状态
.venv/bin/python -m backend --preview preview.html
```

只读命令会使用 R2 的真实状态做判定，并在退出时还原本地 `data/*.json`。

### Server 酱推送

在本地 `.env` 中设置 `SERVERCHAN_SENDKEY`，支持 Turbo 和 Server 酱³。生产环境把该值写入当前调度器的配置：GitHub Actions Secret 或 Cloudflare 调度 Worker 的 `RUNNER_ENV`。每轮把新通知、更新和日程提醒合成一条推送，包含标题与原文链接。推送失败会写入日志，邮件状态仍按邮件投递结果更新。

发送一条测试消息：

```bash
.venv/bin/python -m backend.serverchan
```

### 项目微信服务号

在 Cloudflare Worker 的运行时变量中设置 `WECHAT_SERVICE_NAME` 为服务号名称。可选设置 `WECHAT_SERVICE_QR_URL` 为微信官方二维码图片地址（支持 `https://mp.weixin.qq.com` 和 `https://mmbiz.qpic.cn`）。本地调试在 `cloudflare/.dev.vars` 中配置。

首页和订阅控制台会显示关注入口。自动通知需要另行接入公众号授权和获准使用的消息模板。

### 测试与构建

```bash
.venv/bin/python -m compileall -q backend && .venv/bin/python -m backend.selftest

cd cloudflare
npm run typecheck     # tsc --noEmit
npm test              # 端到端测试
npm run build         # esbuild → dist/index.js
npx wrangler deploy --dry-run --outdir /tmp/yds-dryrun
```

`.github/workflows/worker-ci.yml` 在每次 push 时执行 Worker 侧校验；`notify.yml` 包含入口自检。
两端测试都以非零退出码表示失败。

<p align="right">(<a href="#readme-top">返回顶部</a>)</p>

<a id="deployment"></a>

## 生产部署

### 1. Cloudflare Worker

```bash
cd cloudflare
npx wrangler kv namespace create SUBS   # 把返回的 id 填进 .env 的 KV_SUBS_ID
npm run sync-config                     # 写入自定义域名 routes 与 KV id
bash ../scripts/ops.sh deploy           # 首次部署；凭据取自 .env 的账户级 Token
```

`.env` 里的 `CLOUDFLARE_ACCOUNT_ID` / `CLOUDFLARE_API_TOKEN` 由 `ops.sh` 注入 wrangler，
不需要 `wrangler login`，也不需要 R2 的 Access Key / Secret。只有完全不配 Token 时才走登录态。

Dashboard → Worker → **Settings → Builds → Connect to Git**：

| 字段 | 值 |
|---|---|
| Root directory | `cloudflare` |
| Build command | `npm ci && npm run sync-config && npm run build` |
| Deploy command | `npx wrangler deploy` |
| Build variables | `KV_SUBS_ID`（建议设为 secret）；使用自定义域名时加 `CUSTOM_DOMAIN` |

自定义域名要求 zone 已接入 Cloudflare，绑定后 DNS 记录与证书自动创建。
`wrangler.toml` 设置 `workers_dev = true`，保留 `workers.dev` 备用入口。

### 2. Resend 发件域名

在 Resend → Domains 添加发件域，把控制台给出的 `send`（MX + TXT）与 `resend._domainkey`（TXT）
记录加到 Cloudflare，全部保持 **DNS only（灰云）**。验证通过后创建 Sending access 的 API Key。

完整 DNS 记录说明见 [域名发信配置指南](docs/域名发信配置指南.md)。

### 3. 云端配置与密钥

```bash
bash scripts/ops.sh secrets --dry-run   # 预览将同步的键（不上传）
bash scripts/ops.sh secrets             # 同步 Cloudflare + GitHub 两端
```

脚本从 `.env` 读取、跳过空值，密钥只经 stdin / 临时文件传递，不打印明文。
也可以分别运行 `scripts/cf-secrets.sh`（Wrangler）与 `scripts/gh-secrets.sh`（gh）。
GitHub 侧需要 `gh auth login --web --scopes "repo,workflow"`。

| 位置 | 内容 |
|---|---|
| Cloudflare → Secrets | `UNSUB_SECRET` · `SUBSCRIBE_API_TOKEN` · `RESEND_API_KEY`，可选 `UNSUB_SECRET_PREVIOUS` · `RESEND_WEBHOOK_SECRET` |
| Cloudflare → Variables | `CUSTOM_DOMAIN` 或 `WORKERS_DEV_URL` · `MAIL_FROM_ADDRESS` · `MAIL_TO`，以及显示名与限流参数 |
| Cloudflare → Bindings | `SUBS`（KV） · `RATE`（Durable Object） |
| Cloudflare → 调度 Worker | `RUNNER_ENV`、`CRON_ENABLED`，见 [定时任务配置](docs/Cloudflare定时任务部署指南.md) |
| GitHub → Actions Secrets | 定时与手动运行所需的密钥、域名、发信和 R2 配置 |
| GitHub → Actions Variables | `NOTIFIER_SCHEDULER=cloudflare` 时跳过 GitHub 的定时运行。手动入口仍可用 |

`UNSUB_SECRET` 两端相同，`SUBSCRIBE_API_TOKEN` 两端同名同值，`CUSTOM_DOMAIN` 两端同值；
`UNSUB_URL` / `SUBSCRIBE_API_URL` / `NOTICES_API_URL` 由代码派生，无需填写。

完整的环境信息清单见 [Cloudflare 自动部署指南](docs/Cloudflare自动部署指南.md) 与 [.env.example](.env.example)。
退订链路与签名契约见 [退订服务部署指南](docs/退订服务部署指南.md)。

#### 启用管理员后台

已创建 Worker 并完成 Cloudflare 登录后，在仓库根目录执行：

```bash
bash scripts/ops.sh admin-secrets
```

首次运行请保存终端显示的管理员口令。脚本将口令哈希和会话密钥保存到 `.env` 并批量同步到 Worker。部署包含后台的版本后，访问 `/admin` 登录。轮换时加 `--rotate`，已有会话会在新密钥生效后失效。详见 [Cloudflare 自动部署指南](docs/Cloudflare自动部署指南.md#一键设置管理员密钥)。

在「订阅管理」中搜索邮箱，勾选确认后可将其移出投递名单。账号及订阅偏好会保留，订阅者可以重新登录恢复收信。「通知归档」显示最近同步的通知和时间。

#### 启用 MeoNotifier 通知组

在仓库根目录运行下列命令。脚本会查找 Cloudflare 账号中已有的 D1，执行通知组表迁移，并把绑定所需的配置保存到 `.env`。重复运行时，Wrangler 只应用尚未执行的迁移。

```bash
bash scripts/ops.sh groups-setup
bash scripts/ops.sh deploy
```

默认使用 `.env` 已配置的 `D1_GROUPS_ID`，否则按名称查找 `meonotifier-groups`。如果已有数据库使用其他名称，可运行 `bash scripts/ops.sh groups-setup '已有数据库名'`，也可传入 UUID。使用 Workers Builds 自动部署时，将脚本输出的 `D1_GROUPS_ID` 和 `D1_GROUPS_NAME` 填入构建变量，后续构建会生成 `GROUPS` 绑定。

生成独立的随机 `GROUP_RUNNER_TOKEN`，将同一个值写入站点 Worker 的运行时 Secret 和调度 Worker 的 `RUNNER_ENV`。要保留 GitHub 手动运行，可从根目录 `.env` 通过 `bash scripts/ops.sh secrets --only GROUP_RUNNER_TOKEN` 同步站点 Worker 和 GitHub。通知组邮件使用站点 Worker 的 Resend 配置。部署站点 Worker 后，在 `/admin/groups` 向已注册邮箱授予创建权限，通过 `/groups` 创建、试抓和订阅通知组。

网站组每 15 分钟调度一轮。首次抓取仅建立基线。公开组须完成所有来源的复检并由管理员审核。启用 AI 配置可生成逐网址提示词、筛选变更并为公开组提出 Skill 候选版本。未配置 AI 时，试抓使用通用提示词，检测到正文变更即通知。

### 4. 推送与验证

```bash
git add . && git commit -m "init: 研电赛通知订阅器"
git push origin main
```

推送后，已连接仓库的 Workers Builds 会部署站点。要迁移定时任务，按 [定时任务部署指南](docs/Cloudflare定时任务部署指南.md) 配置和启用调度 Worker，然后在 Cloudflare 的 Past Events 和网站组设置页确认运行结果。
首次运行建立去重基线并推送最近 8 条通知；之后每天 10:00 / 20:00 自动检查，无新公告时直接结束。

<p align="right">(<a href="#readme-top">返回顶部</a>)</p>

<a id="configuration"></a>

## 配置说明

Python 优先读取进程环境变量，其次读取本地 `.env`，最后使用内置默认值。生产任务从 GitHub Actions Secrets 或调度 Worker 的 `RUNNER_ENV` 注入环境变量。
Git 会忽略 `.env`、`.env.cron` 和 `cloudflare/.dev.vars`。`skills/yds/config.yaml` 描述来源、去重和主题等业务规则。

| 派生项 | 规则 |
|---|---|
| `PUBLIC_BASE_URL` | 显式值 → `https://<CUSTOM_DOMAIN>` → `<WORKERS_DEV_URL>` |
| `UNSUB_URL` | `<生效地址>/unsubscribe` |
| `SUBSCRIBE_API_URL` | `<生效地址>/api/list` |
| `NOTICES_API_URL` | `<生效地址>/api/notices` |
| `MAIL_FROM` | `MAIL_FROM_NAME <MAIL_FROM_ADDRESS>` |

- 域名只填一处：改 `CUSTOM_DOMAIN` 后，登录链接、退订链接与名单 API 地址自动跟随。
- 发件域名独立于站点域名；`MAIL_FROM_ADDRESS` 只需属于 Resend 已验证域名。
- 显示名固定带 `[非官方]`：`MAIL_FROM_NAME` 只写基础名，Worker 的 `unofficialSenderName()`
  与 Python 的 `unofficial_sender_name()` 补上后缀，漏配变量也不会丢。
- 页脚统一：「非官方声明 + 项目地址 + 错误报告」集中在 `cloudflare/src/platform/static.ts`。
- 提示词在 `skills/yds/prompts/`，版本由 `skills/yds/prompts/manifest.yaml` 的 `active` 决定：
  `notices: v2`（分类 / 摘要 / 紧急度 / 赛事名 / 阶段 / 面向人群 / 行动建议 / 事件日期）、
  `contest_status: v1`（赛事是否结束）、`digest: v1`（预留，不参与运行时）。

### 单独运行研电赛 Skill

`skills/yds/` 包含 Skill 清单、来源与赛程规则、赛事与角色契约，以及版本化 AI 提示词。通知工作流显式加载 `yds`。默认命令仍加载研电赛，`--config FILE` 可覆盖业务配置。

```bash
python -m backend --skill yds --check
```

研电赛继续使用当前订阅与去重数据。公开通知组的 Skill 仍由通知组任务独立读取，不参与研电赛的执行。

### 业务规则（skills/yds/config.yaml）关键值

| 键 | 值 | 作用 |
|---|---|---|
| `push_max_age_days` | `14` | 超过该天数的「新条目」只归档、不推送 |
| `catchup_threshold` / `catchup_size` | `10` / `8` | 单轮新增超过阈值时按发布时间只推最近 8 条 |
| `baseline_size` | `8` | 首次运行建立基线时推送的条数 |
| `contest_status.check_days` | `14` | AI 复核赛事状态的间隔 |
| `contest_status.ended_scan_days` | `14` | 已结束赛事的扫描间隔 |
| `digest_hour` | `10` | 北京时间 10:00 开始发送日报 / 周报，窗口 8 小时 |
| `full_check_limit` | `30` | 每日详情抽检条数，用于发现正文 / 附件修订 |
| `notices_limit` | `200` | 归档条数上限 |
| `schedule.refresh_days` / `horizons` | `7` / `[30, 7, 3, 1]` | 赛程表刷新间隔与提醒提前天数 |
| `schedule.include` | `[电子设计竞赛]` | 生成 T-N 提醒的赛事 |
| `personas[].key` | `student` / `advisor` / `admin` / `organizer` | 四类人员视角，`mail_to` 留空时跟随 `MAIL_TO` |

`ended_scan_days` 与 `push_max_age_days` 同为 14 天：复扫间隔不得超过推送窗口，
否则复扫才发现的条目会超龄只归档。定时任务若常延迟超过 1 天，可把 `ended_scan_days` 调小到 12。
`contest_status.enabled: false` 时所有赛事每天扫。

各赛事独立专区默认全部启用，可在 `sources[].contests` 中缩小范围：

```yaml
sources:
  - key: cpipc_zones
    enabled: true
    contests:
      - 电子设计竞赛
      - 创“芯”大赛
```

可选环境变量：`RESEND_WEBHOOK_SECRET`（端点填 `https://<站点>/api/webhooks/resend`，
勾选 `email.bounced` / `email.complained` / `suppression.added`）、`PUBLISH_NOTICES`（归档同步开关）、
`HEARTBEAT_URL`（外部 dead-man switch ping 地址）、`ALERT_WEBHOOK_URL`（失败时接收 POST JSON 的告警地址）。

### AI 分析

Python 抓取任务默认走 DeepSeek 的 OpenAI 兼容接口，
`AI_ENABLED=false` 或 `AI_API_KEY` 留空时退回关键词分类与正则日期抽取，不影响发信。

| 配置 | 默认值 |
|---|---|
| `AI_ENABLED` / `AI_API_KEY` | `true` / 空（必填以启用） |
| `AI_BASE_URL` / `AI_MODEL` | `https://api.deepseek.com` / `deepseek-flash` |
| `AI_THINKING` / `AI_TEMPERATURE` | `false` / `0.1` |
| `AI_MAX_TOKENS` / `AI_BATCH_SIZE` / `AI_TIMEOUT` | `4096` / `8` / `60` |
| `AI_MAX_BODY_CHARS` | `3000`（单条正文截断长度） |

结果按内容指纹缓存在 `data/ai.json`，无新公告且缓存收敛时零 API 调用；
提示词版本变化会让缓存全量重算。

### 状态后端

Cloudflare 容器执行研电赛任务时需要已初始化的 **Cloudflare R2** 状态。GitHub 工作流和本地运行支持 R2，也支持使用本地 JSON。GitHub 工作流可将本地 JSON 回写仓库。
对象布局为 `state/<文件名>.json.gz`，一个状态一个对象。

| 变量 | 说明 |
|---|---|
| `CLOUDFLARE_ACCOUNT_ID` / `CLOUDFLARE_API_TOKEN` | 账号 ID 及具备 R2 状态桶读写权限的账号令牌 |
| `R2_BUCKET` / `R2_PREFIX` | 状态桶名与前缀，默认前缀为 `state` |
| `STATE_BACKEND` | `auto`（凭据齐全时用 R2）、`r2`（部署容器时填写）、`local`（本地 JSON） |

上传前用远端 ETag 做一次条件读取，被别的运行改过时报冲突并保留对方版本；
Cloudflare 调度由 Durable Object 避免重复触发和重叠运行。GitHub Actions 通过 `concurrency` 避免同一工作流并发。跨平台手动运行前请先暂停当前自动调度。
内容未变的文件不产生写操作。
R2 读不到（网络 / 权限 / 桶名错）或状态对象全丢时直接中止，避免用陈旧基线重复发信。
写回失败会落 `data/.state-push-failed`，对应的容器任务或 GitHub 工作流会报错。
日常通过 `bash scripts/ops.sh r2 <子命令>` 查看、比对与维护远端对象。

### 抓取标识与 robots 策略

- 网页采集默认使用标准 Chromium 桌面 User-Agent。研电赛采集可用 `CRAWLER_UA` 覆盖。默认的 robots.txt 检查仍按各自的采集身份匹配站点规则。
- `RESPECT_ROBOTS`：`enforce`（代码默认，命中 `Disallow` 的地址一个字节都不请求）/ `warn`（只记日志、继续抓取）/ `off`（不校验）。取不到 robots.txt 时按放行处理。

行为与合规边界见 [数据来源与免责声明](#disclaimer)。

### 通知智能体与 Skill 模板

登录后默认进入 `/skills` 工作台，每个入口对应一个独立的网站组设置。工作台支持名称、网址与状态筛选，以及直接暂停、启用和重试。研电赛与自建网站组共用通知列表、月历、重要通知筛选、个人日历和 RSS。网站组按适用人员、通知类型和来源筛选，日历与 RSS 只提供当前账号的接收范围。研电赛另有赛事筛选和官方赛程。科研通知模板使用桂电科研院、研究生院、南宁研究院、广西教育厅和科技厅的六个公开栏目。新建后默认暂停，试抓通过后启用。

- 模板清单：`skills/catalog.json`。新增网站通知 Skill 时增加 `kind: "template"` 的条目，填写唯一 `id`、名称、版本、描述、监控提示词及网址数组；共用监控和摘要默认值来自 `skills/web-monitor/defaults.json`。添加同一模板多次会创建独立网站组。
- 设置框架：`cloudflare/src/ui/workspace.ts` 和 `cloudflare/src/ui/skill-settings.ts`；网站组设置和权限统一走现有 `/groups` 接口。老网站组无需迁移，频率默认即时。
- 交互：桌面使用侧栏与分区设置，手机使用同一组导航链接和单列布局。修改后明确保存，保存后返回原设置位置；离开页面或提交另一处表单前提醒未保存的修改。研电赛保留批量暂存与自动保存，新增赛事搜索，搜索不会改变已选赛事。
- 调度器每 15 分钟触发网站组任务。新网址和手动重试优先进入下一轮，正常监控每 6 小时检查一次。页面显示后台连接情况和各网址最近的检查结果、失败原因与样本。
- 凭据：优先使用两端同值的 `GROUP_RUNNER_TOKEN`，留空时复用 `SUBSCRIBE_API_TOKEN`。两者都缺失时任务明确失败。不要仅在一端设置专用凭据。
- 通知：组主可选择即时、日报或周报，并修改摘要规则。日报在北京时间 10:00 后、周报在周一 10:00 后的任务中发送；暂停会清除待发通知。首次采集只建立基线，不发送历史内容。

新部署按 [定时任务部署指南](docs/Cloudflare定时任务部署指南.md) 操作。启用后可添加一个公开网址试抓，观察网站组的最近检查时间和状态。

### 目录结构

```
yds-notifier/
├── scheduler/                   # Cloudflare Cron Worker、Python 容器镜像与入口
├── backend/                     # Python 定时任务与命令入口
│   ├── yds/                     # 研电赛编排、来源、赛程、分析、摘要和归档同步
│   ├── groups/                  # 自定义网址探测、变更分析和 Skill 评估
│   ├── crawl/ · ai/             # 抓取与 robots 规则、共享 AI 客户端
│   ├── notifications/           # 发信接口、Server 酱、退订与日历签名
│   └── store/                   # R2 状态与运行锁
├── cloudflare/                  # Worker 构建、绑定、D1 迁移和测试
│   └── src/
│       ├── index.ts             # 路由和 Durable Object 导出
│       ├── accounts/ · admin/   # 账号订阅、管理员会话与操作
│       ├── groups/              # 通知组、公开审核、任务回写与投递
│       ├── notices/             # 归档、RSS 和个人日历
│       ├── mail/ · platform/    # 出站邮件、回调、HTTP、安全和配置
│       └── ui/                  # 由 Worker 渲染的页面、样式和浏览器脚本
├── skills/yds/                  # 研电赛 Skill 清单、规则、契约与提示词
├── scripts/                     # 运维入口、密钥同步和 R2 工具
├── docs/                        # 部署、订阅、发信和设计说明
├── data/                        # 研电赛去重、摘要、分析与赛程状态
└── .github/workflows/            # GitHub 调度、手动任务和 Worker 持续集成
```

<p align="right">(<a href="#readme-top">返回顶部</a>)</p>

<a id="security"></a>

## 安全设计

| 风险 | 防护措施 |
|---|---|
| Host 头注入钓鱼 | 对外链接只由 `CUSTOM_DOMAIN` / 显式地址派生，不信任请求 Host；缺失即 fail-closed |
| 单人退订影响所有人 | 退订按邮箱签发，Worker 不持有 GitHub 凭据 |
| 链接伪造 | HMAC-SHA256 + 显式过期时间 + 常量时间比较，支持双密钥轮换 |
| CSRF / 越权方法 | `Origin` + `Sec-Fetch-Site` 同源校验、SameSite Cookie、method 白名单与 405 |
| XSS / 点击劫持 | 每次响应随机 CSP nonce、全量 HTML 转义、`X-Frame-Options: DENY` |
| 中间层注入脚本 | 所有响应带 `Cache-Control: no-transform`，拒绝改写响应体 |
| 内部信息泄露 | 上游异常只写日志，对访客返回统一文案 |
| 接口滥用 | Durable Object 按 IP / 邮箱 / 全局 / 名单 API 四重限流 |
| SSRF | 源站 host 白名单、URL scheme 与邮箱 CRLF 校验 |
| 凭据泄露 | `.env` / `.dev.vars` / `dist` / `node_modules` 全部忽略；Actions 权限收敛到 job 级 |

<p align="right">(<a href="#readme-top">返回顶部</a>)</p>

<a id="maintenance"></a>

## 运维与自定义

日常操作统一走 `bash scripts/ops.sh <命令>`（`lib.sh` 提供公共函数，警告走 stderr，密钥不回显）：

| 命令 | 作用 |
|---|---|
| `doctor` | 体检：工具链、配置、两端登录与密钥、KV id、状态后端、线上健康 |
| `status` | 查看配置、线上端点、最近部署与 Actions 运行 |
| `config show\|get\|set\|check` | 查看 / 修改 / 校验 `.env`（`show` 自动脱敏） |
| `secrets` | 从 `.env` 同步密钥到 Cloudflare + GitHub（支持 `--dry-run`） |
| `admin-secrets` | 生成并批量上传管理员密钥到 Cloudflare（加 `--rotate` 轮换） |
| `groups-setup [数据库名或 UUID]` | 复用已有 D1，迁移通知组表并保存绑定配置 |
| `cf-secrets` / `gh-secrets` | 只同步其中一端（支持 `--only KEY` / `--list`） |
| `dev-vars` | 从 `.env` 生成 `cloudflare/.dev.vars` |
| `check` | Python 自测 + Worker 类型 / 测试 / 构建 + Wrangler 干跑 |
| `deploy` | 构建并部署 Worker，随后探测 `/health` |
| `notify normal\|check` / `logs` | 触发或查看 GitHub Actions |
| `r2 status\|diff\|pull\|seed\|refresh\|enable` | 查看 / 比对 / 维护 R2 状态对象 |
| `login` / `logout` | 可选：完全没有配置账户级 Token 时才用 wrangler 登录态 |

| 想做的事 | 改哪里 |
|---|---|
| 增删数据源 / 改抓取深度 | `skills/yds/config.yaml` |
| 接入新站点 | `backend/yds/sources.py` 继承 `BaseSource`，配置 `allowed_hosts` |
| 更换发信服务商 | `backend/notifications/senders.py` 继承 `BaseSender` |
| 调整邮件样式 | `backend/yds/mailer.py` 的 `build_html` |
| 修改 Worker 界面 / 后端 | `cloudflare/src/ui/` 与相应的账号、通知组或归档模块 |
| 调整栏目 | 同步修改 `cloudflare/src/accounts/auth.ts` 的 `CATEGORIES` 与 `backend/yds/recipients.py` 的 `CATEGORY_TO_KEY` |
| 更换站点域名 | 改 `.env` 的 `CUSTOM_DOMAIN`，跑 `ops.sh secrets` 与 `ops.sh deploy` |
| 更换发件地址 | 改 `MAIL_FROM_ADDRESS` 并跑 `ops.sh secrets`；Resend 侧需先验证该域名 |

<p align="right">(<a href="#readme-top">返回顶部</a>)</p>

<a id="faq"></a>

## 常见问题

| 现象 | 排查方向 |
|---|---|
| 收不到邮件 | 看 Actions 日志；`403 domain is not verified` 是 DNS 未验证，`535` 是 SMTP 授权码错误 |
| 登录接口 500 / 502 | 对外地址三个变量一个都没配（fail-closed）；或 Worker 缺 `RESEND_API_KEY` |
| 点「发送登录邮件」无邮件 | Cloudflare 的 `RESEND_API_KEY` 与 GitHub 侧是两个独立配置，两边都要填 |
| 自定义域生效后 workers.dev 404 | `workers_dev` 被关闭；本项目 `wrangler.toml` 已设为 `true` |
| 退订链接提示失效 | 多为两端 `UNSUB_SECRET` 不一致，或链接超过 `UNSUB_TTL_DAYS`（默认 180 天） |
| Worker 读不到变量 | 变量填进了 Build variables（仅构建期可见），应移到 Variables and Secrets |
| 归档 / RSS / 日历一直为空 | 看 Actions 日志有没有「归档数据已同步」；`403 Just a moment...` 是自定义域被 Cloudflare 托管质询，填 `WORKERS_DEV_URL` 让机器接口走 workers.dev |
| 日历显示发布日期 | 该公告正文里没有明确日期，或 AI 未启用且规则没抽到；看 `data/ai.json` 的 `items[].analysis.events`，或填 `AI_API_KEY` 启用语义抽取 |
| AI 没有生效 / 费用担心 | 看 Actions 日志「AI 未启用」或「AI 完成：N 次调用」；结果按内容指纹缓存，也可设 `AI_ENABLED=false` |
| 会不会漏通知 | 状态回写失败时下轮会重发未确认的通知，宁可重复、不漏发 |

<p align="right">(<a href="#readme-top">返回顶部</a>)</p>

<a id="contributing"></a>

## 贡献指南

1. Fork 本仓库，创建特性分支：`git checkout -b feature/your-feature`
2. 提交前跑通本地校验：`backend.selftest`、`npm run typecheck`、`npm test`、`npm run build`
3. 提交变更：`git commit -m "feat: ..."` 并发起 Pull Request

请勿提交任何真实凭据：`.env`、`cloudflare/.dev.vars`、`dist/`、`node_modules/` 均已忽略；
如新增配置项，请同步更新 `.env.example` 与 `cloudflare/.dev.vars.example`。
问题与建议请通过 [Issues][issues-url] 提出。

<p align="right">(<a href="#readme-top">返回顶部</a>)</p>

<a id="disclaimer"></a>

## 数据来源与免责声明

> 本章节涉及本站点的访问边界。部署或使用本项目前请先读完；继续使用即视为已知悉下列内容并自行承担相应责任。

**1. 非官方**
本项目是个人维护的第三方工具，与教育部学位与研究生教育发展中心、中国电子学会、中国研究生创新实践系列大赛组委会及研创网（`cpipc.acge.org.cn`）无任何隶属、委托或合作关系，不代表上述机构的立场，也未获其背书。所有通知内容的著作权归主办方及原发布方所有。

**2. 数据源 robots.txt 现状**
目标站点 `https://cpipc.acge.org.cn/robots.txt` 当前内容为：

```
User-agent: *
Disallow: /
```

即明确禁止一切爬虫抓取全站内容。该文件不构成任何形式的授权，本项目也未取得站方的书面许可或口头同意。本项目的存在不代表站方对抓取行为的认可。

**3. 抓取范围、频率与克制措施**

- 频率为每天北京时间 10:00 和 20:00 各一轮。上午轮扫描常规栏目与进行中的赛事专区，晚上轮只扫更新活跃的栏目。AI 判定已结束的赛事每 14 天扫一次，只有出现新条目才请求对应详情页。
- 并发：同一主机最多 2 个在途请求，失败按 1.5 倍退避重试，遇 429 / 5xx 退让；
- 范围：只读取公开页面中的标题、发布时间、摘要文字与附件下载地址，不触碰登录态、后台接口、表单提交与任何访问控制；
- 标识：请求头使用如实的 `yds-notifier/1.0 (+仓库地址)`，不伪装成浏览器，便于站方识别与联系；
- 本地留存：`data/` 下为去重指纹、AI 生成的元数据（阶段、面向人群、事件日期）与用于日期抽取的截断正文片段（单条上限 `AI_MAX_BODY_CHARS`，默认 3000 字符），不镜像完整页面。

**4. robots.txt 策略与当前部署取值**
抓取层（`backend/crawl/fetch.py` + `backend/crawl/robots.py`）解析目标站 robots.txt，提供三档策略：`enforce`（代码默认，命中 `Disallow` 的地址一个字节都不请求）、`warn`（只记日志、继续抓取）、`off`（不校验）。取不到 robots.txt 时按放行处理，避免站点抖动导致整轮停摆。
**当前在线实例设为 `warn`**：维护者已知悉站方禁止，仍以个人订阅用途保持低频抓取，相应责任由维护者承担。自行部署者应独立选择策略，并对自己实例的抓取行为负责。

**5. 停止与删除**
站方、主办方或权利人如认为本项目不合适，可通过 [Issues][issues-url] 或仓库主页所列联系方式告知。维护者确认身份与诉求后，将在 24 小时内停止相关抓取、下线在线服务并清除已存数据。

**6. 使用者责任**
本项目以「现状」提供，不附带任何明示或默示担保。自行部署者应独立评估目标站点的服务条款、`robots.txt` 与所在地法律法规，并自行承担由此产生的全部风险与责任；因使用本项目造成的任何直接或间接损失，维护者不承担责任。

<p align="right">(<a href="#readme-top">返回顶部</a>)</p>

<a id="license"></a>

## 许可证

本项目当前未指定开源许可证，主要用于个人学习与自用部署。
如需以明确的开源许可发布，请先与维护者确认并补充 `LICENSE` 文件。

<p align="right">(<a href="#readme-top">返回顶部</a>)</p>

<!-- MARKDOWN LINKS -->
[notify-shield]: https://github.com/ikaraseay/yds-notifier/actions/workflows/notify.yml/badge.svg
[notify-url]: https://github.com/ikaraseay/yds-notifier/actions/workflows/notify.yml
[ci-shield]: https://github.com/ikaraseay/yds-notifier/actions/workflows/worker-ci.yml/badge.svg
[ci-url]: https://github.com/ikaraseay/yds-notifier/actions/workflows/worker-ci.yml
[cf-shield]: https://img.shields.io/badge/Cloudflare-Workers-F38020?logo=cloudflare&logoColor=white
[cf-url]: https://developers.cloudflare.com/workers/
[py-shield]: https://img.shields.io/badge/Python-3.11%2B-3776AB?logo=python&logoColor=white
[py-url]: https://www.python.org/
[ts-shield]: https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white
[ts-url]: https://www.typescriptlang.org/
[live-shield]: https://img.shields.io/badge/status-live-brightgreen
[repo-url]: https://github.com/ikaraseay/yds-notifier
[issues-url]: https://github.com/ikaraseay/yds-notifier/issues
