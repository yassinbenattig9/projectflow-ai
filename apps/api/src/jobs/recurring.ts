import { admin } from "../lib/ctx.js";

type Batch = (limit: number) => Promise<{ created: number; failed: number }>;
const LIMIT = 200;
const fromDb: Batch = async (p_limit) => {
  const { data, error } = await admin.rpc("run_recurring", { p_limit });
  if (error) throw new Error(error.message);
  return data as { created: number; failed: number };
};

/** Creates the next task of every series whose date has come. The rules (dates, time zone, one copy at a time) are in run_recurring(). */
export async function runRecurring(deadline = Date.now() + 20_000, batch: Batch = fromDb): Promise<{ created: number; failed: number }> {
  const total = { created: 0, failed: 0 };
  for (;;) {
    const { created, failed } = await batch(LIMIT);
    total.created += created;
    total.failed = failed; // the same ones fail again on each round
    if (created + failed < LIMIT || !created || Date.now() > deadline - 5_000) break; // a short batch was the last; the rest waits for the next run
  }
  if (total.failed) throw new Error(`${total.failed} repeating tasks could not be created (${total.created} were); see the database log`);
  return total;
}
