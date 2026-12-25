import { serve } from "@hono/node-server";
import app from "./app.js";
import { provider } from "./lib/ai.js";
import { env } from "./lib/ctx.js";
import { runJobs } from "./jobs/runner.js";

// a server of our own needs no cron: the same runner as GET /cron/jobs, once a minute (jobs hold a lease, so several servers are fine)
if (process.env.NODE_ENV !== "test") {
  setTimeout(() => void runJobs(), 15_000).unref();
  setInterval(() => void runJobs(), 60_000).unref();
}

serve({ fetch: app.fetch, port: env.PORT }, (i) => console.info(`ProjectFlow API on :${i.port} — AI ${provider ?? "fallback mode"}`));
