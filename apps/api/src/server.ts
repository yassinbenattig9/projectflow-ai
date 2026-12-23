import { serve } from "@hono/node-server";
import app from "./app.js";
import { provider } from "./lib/ai.js";
import { env } from "./lib/ctx.js";
import { startStorageGc } from "./jobs/storage-gc.js";
import { startEmailIntake } from "./jobs/email-intake.js";
import { runAutopilot } from "./routes/autopilot.js";
import { startOutbox } from "./jobs/outbox.js";

if (process.env.NODE_ENV !== "test") startStorageGc();
if (process.env.NODE_ENV !== "test") startEmailIntake();
// Vercel runs autopilot from the daily cron; the Node server checks every 5 minutes.
if (process.env.NODE_ENV !== "test") setInterval(() => void runAutopilot().catch((e) => console.error("autopilot failed", e)), 5 * 60_000).unref();
if (process.env.NODE_ENV !== "test") startOutbox();

serve({ fetch: app.fetch, port: env.PORT }, (i) => console.info(`ProjectFlow API on :${i.port} — AI ${provider ?? "fallback mode"}`));
