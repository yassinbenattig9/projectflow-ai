import { admin } from "../lib/ctx.js";
import { mailConfigs } from "../lib/email.js";
import { runAutopilot } from "../routes/autopilot.js";
import { runDigest } from "./digest.js";
import { runEmailIntake } from "./email-intake.js";
import { runInbound, runMail } from "./mail.js";
import { runOutbox } from "./outbox.js";
import { runPurge } from "./purge.js";
import { runRecurring } from "./recurring.js";
import { sweepOrphans } from "./storage-gc.js";
import { runWebhooks } from "./webhooks.js";

/** `everyS`: how often it is worth running. `run` stops by itself before `deadline` (ms timestamp) and throws to report a failure. */
export interface Job { name: string; everyS: number; lane: string; run(deadline: number): Promise<unknown> }

const minute = 50; // called every minute: a few seconds of jitter must not skip a turn
export const JOBS: Job[] = [
  // one after the other: mail read now can notify somebody, and that notification can leave in the same pass
  { name: "mail-inbound", everyS: minute, lane: "mail", run: (d) => runInbound(d) },
  { name: "notifications", everyS: minute, lane: "mail", run: (d) => runDigest(d) },
  { name: "mail", everyS: minute, lane: "mail", run: (d) => runMail(d) },
  { name: "webhooks", everyS: minute, lane: "webhooks", run: (d) => runWebhooks(d - Date.now()) },
  { name: "mailbox-replies", everyS: minute, lane: "mailbox", run: () => runOutbox() },
  { name: "mailbox-intake", everyS: Math.max(Number(process.env.EMAIL_INTAKE_INTERVAL_MIN) || 5, 1) * 60 - 10, lane: "mailbox", run: (d) => runEmailIntake(d) },
  { name: "autopilot", everyS: 290, lane: "autopilot", run: (d) => runAutopilot(d) },
  { name: "recurring-tasks", everyS: minute, lane: "tasks", run: (d) => runRecurring(d) },
  { name: "storage-gc", everyS: 3590, lane: "upkeep", run: () => sweepOrphans() },
  { name: "purge", everyS: 3590, lane: "upkeep", run: () => runPurge() },
  { name: "trial-reminders", everyS: 6 * 3600, lane: "upkeep", run: async () => { const { error } = await admin.rpc("trial_reminders"); if (error) throw new Error(error.message); } },
  { name: "mail-cleanup", everyS: 23 * 3600, lane: "upkeep", run: async () => { const { error } = await admin.rpc("mail_cleanup"); if (error) throw new Error(error.message); } },
];

/** The database side of the lease; tests replace it. */
export interface JobStore { claim(job: string, everyS: number): Promise<string | null>; finish(job: string, lease: string, error: string | null): Promise<void> }
// longer than a serverless function lives (300 s at most here): a second runner starts a job again only when the first is dead
const LEASE_S = 310;
const dbJobs: JobStore = {
  claim: async (job, everyS) => {
    const { data, error } = await admin.rpc("job_claim", { p_job: job, p_every_s: everyS, p_lease_s: LEASE_S });
    if (error) throw new Error(error.message);
    return (data as string | null) || null;
  },
  finish: async (job, lease, err) => { const { error } = await admin.rpc("job_finish", { p_job: job, p_lease: lease, p_error: err }); if (error) console.error("jobs: could not record", job, error.message); },
};

/**
 * Runs every job that is due, each at most once at a time across all instances. Call it as often as you like: once a minute from
 * pg_cron, once a day from Vercel's free cron, or from the Node server's timer. One failing job never stops the others.
 */
export async function runJobs(budgetMs = 50_000, jobs: Job[] = JOBS, store: JobStore = dbJobs): Promise<Record<string, "ok" | "failed">> {
  const deadline = Date.now() + budgetMs, ran: Record<string, "ok" | "failed"> = {};
  const lanes = [...new Set(jobs.map((j) => j.lane))].map((lane) => jobs.filter((j) => j.lane === lane));
  await Promise.all(lanes.map(async (lane) => {
    for (const job of lane) {
      if (Date.now() > deadline - 5_000) return; // no time left: still due next minute
      let lease: string | null = null;
      try {
        lease = await store.claim(job.name, job.everyS);
        if (!lease) continue;
        await job.run(deadline);
        ran[job.name] = "ok";
        await store.finish(job.name, lease, null);
      } catch (e) {
        const error = e instanceof Error ? e.message : String(e);
        console.error(`job ${job.name} failed:`, error);
        ran[job.name] = "failed";
        if (lease) await store.finish(job.name, lease, error || "failed").catch(() => {});
      }
    }
  }));
  return ran;
}
