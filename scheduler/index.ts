import { DurableObject } from "cloudflare:workers";

type Job = "yds" | "groups";

interface Env {
  NOTIFIER_JOB: DurableObjectNamespace<NotifierJob>;
  CRON_ENABLED?: string;
  RUNNER_ENV?: string;
}

export class NotifierJob extends DurableObject<Env> {
  async run(job: Job, scheduledTime: number): Promise<void> {
    const container = this.ctx.container;
    if (!container) throw new Error("Notifier container is unavailable");
    const config = this.env.RUNNER_ENV;
    if (!config?.trim()) throw new Error("RUNNER_ENV secret is required");

    const started = await this.ctx.blockConcurrencyWhile(async () => {
      const lastAttempt = await this.ctx.storage.get<number>("lastAttempt");
      if (lastAttempt !== undefined && scheduledTime <= lastAttempt) {
        console.info("Skipping duplicate or stale run", { job, scheduledTime });
        return false;
      }
      if (container.running) {
        console.warn("Skipping overlapping run", { job, scheduledTime });
        return false;
      }
      await this.ctx.storage.put("lastAttempt", scheduledTime);
      container.start({
        image: container.images.runner,
        instance: "lite",
        enableInternet: true,
        env: { RUNNER_JOB: job, RUNNER_ENV: config },
      });
      return true;
    });
    if (started) await container.monitor();
  }
}

export default {
  async scheduled(controller, env) {
    if (env.CRON_ENABLED !== "true") {
      console.info("Notifier cron is disabled", { cron: controller.cron });
      return;
    }
    switch (controller.cron) {
      case "0 2,12 * * *":
        await env.NOTIFIER_JOB.getByName("yds").run("yds", controller.scheduledTime);
        break;
      case "7,22,37,52 * * * *":
        await env.NOTIFIER_JOB.getByName("groups").run("groups", controller.scheduledTime);
        break;
      default:
        throw new Error("Unexpected notifier cron expression");
    }
  },
} satisfies ExportedHandler<Env>;
