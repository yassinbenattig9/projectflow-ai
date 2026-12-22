import { serve } from "@hono/node-server";
import app from "./app.js";
import { provider } from "./lib/ai.js";
import { env } from "./lib/ctx.js";
import { startStorageGc } from "./jobs/storage-gc.js";
import { startEmailIntake } from "./jobs/email-intake.js";

if (process.env.NODE_ENV !== "test") startStorageGc();
if (process.env.NODE_ENV !== "test") startEmailIntake();

serve({ fetch: app.fetch, port: env.PORT }, (i) => console.info(`ProjectFlow API on :${i.port} — AI ${provider ?? "fallback mode"}`));
