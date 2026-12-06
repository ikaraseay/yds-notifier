/**
 * Cloudflare 定时调度器（免费版可用）
 *
 * 背景：GitHub Actions 的 schedule 触发会被排队，通常延迟 5～30 分钟，
 * 而研电赛通知对时效敏感。这里把「什么时候跑」的时钟交给 Cloudflare Cron
 * Triggers —— 到点由本 Worker 调用 GitHub 的 workflow_dispatch 接口，
 * 实际抓取与发信仍在 GitHub Actions 中执行（实测派发后十几秒开跑）。
 *
 * 免费版可用：Cron Triggers 不需要 Workers Paid，也不需要 Containers。
 *
 * 需要的配置（Secrets / Variables）：
 *   GITHUB_TOKEN  —— 对仓库有 Actions: write 权限的令牌（推荐 fine-grained PAT）
 *   GITHUB_OWNER  —— 仓库所属账号，默认 ikaraseay
 *   GITHUB_REPO   —— 仓库名，默认 yds-notifier
 *   GITHUB_REF    —— 派发时使用的分支，默认 main
 *   TRIGGER_TOKEN —— 可选；设置后允许用 POST /trigger 手动触发
 */

interface Env {
  GITHUB_TOKEN?: string;
  GITHUB_OWNER?: string;
  GITHUB_REPO?: string;
  GITHUB_REF?: string;
  TRIGGER_TOKEN?: string;
}

/** Cron 表达式 → 工作流文件与输入。Cron 在 Cloudflare 侧按 UTC 解释。 */
const JOBS: Record<string, { workflow: string; inputs?: Record<string, string> }> = {
  "0 2,12 * * *": { workflow: "notify.yml", inputs: { mode: "normal" } },
  "7,22,37,52 * * * *": { workflow: "groups.yml" },
};

function owner(env: Env): string {
  return (env.GITHUB_OWNER || "ikaraseay").trim();
}

function repo(env: Env): string {
  return (env.GITHUB_REPO || "yds-notifier").trim();
}

function ref(env: Env): string {
  return (env.GITHUB_REF || "main").trim();
}

/** 常量时间比较，避免逐字符比较泄露前缀。 */
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function dispatch(env: Env, workflow: string, inputs?: Record<string, string>): Promise<void> {
  const token = (env.GITHUB_TOKEN || "").trim();
  if (!token) throw new Error("缺少 GITHUB_TOKEN，无法派发工作流");
  const response = await fetch(
    `https://api.github.com/repos/${owner(env)}/${repo(env)}/actions/workflows/${workflow}/dispatches`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "meonotifier-scheduler",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ ref: ref(env), ...(inputs ? { inputs } : {}) }),
    },
  );
  if (response.status !== 204) {
    const detail = (await response.text()).slice(0, 300);
    throw new Error(`派发 ${workflow} 失败：HTTP ${response.status} ${detail}`);
  }
}

export default {
  async scheduled(controller: ScheduledController, env: Env): Promise<void> {
    const job = JOBS[controller.cron];
    if (!job) throw new Error(`未知的 Cron 表达式：${controller.cron}`);
    await dispatch(env, job.workflow, job.inputs);
    console.info("已派发工作流", { cron: controller.cron, workflow: job.workflow });
  },

  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/health") {
      return new Response("ok", { headers: { "content-type": "text/plain" } });
    }
    if (request.method === "POST" && url.pathname === "/trigger") {
      const expected = (env.TRIGGER_TOKEN || "").trim();
      if (!expected) return new Response("未启用手动触发", { status: 404 });
      const given = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
      if (!safeEqual(given, expected)) return new Response("unauthorized", { status: 401 });
      const job = url.searchParams.get("job") === "groups" ? "groups" : "notify";
      const workflow = JOBS[job === "groups" ? "7,22,37,52 * * * *" : "0 2,12 * * *"];
      await dispatch(env, workflow.workflow, workflow.inputs);
      return new Response("dispatched", { status: 202 });
    }
    return new Response("not found", { status: 404 });
  },
};
