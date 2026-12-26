/**
 * The process-wide job queue, with every job kind registered, and the
 * scheduler that submits due health checks.
 */
import { generateJob } from "../ai/generate.ts";
import { CheckScheduler, scraperCheckJob } from "../scrapers/checks.ts";
import { apiRunJob } from "../scrapers/connected-run.ts";
import { checkJob, inspectJob, networkJob, runJob } from "./kinds.ts";
import { JobQueue, limitsFromEnv } from "./queue.ts";

export const queue = new JobQueue(limitsFromEnv());

queue.register("inspect", inspectJob);
queue.register("network", networkJob);
queue.register("run", runJob);
queue.register("check", checkJob);
queue.register("scraper-check", scraperCheckJob);
queue.register("generate", generateJob);
queue.register("api-run", apiRunJob);

export const scheduler = new CheckScheduler(queue);

// The dev server re-evaluates this module when its code changes: retire the
// previous queue and scheduler so they don't keep running beside the new ones.
const previous = globalThis as {
  __scrapeWeaverJobs?: { queue: JobQueue; scheduler: CheckScheduler };
};
previous.__scrapeWeaverJobs?.scheduler.stop();
previous.__scrapeWeaverJobs?.queue.close();
previous.__scrapeWeaverJobs = { queue, scheduler };
