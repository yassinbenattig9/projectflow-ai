import { admin } from "../lib/ctx.js";

/**
 * Turns due notifications into emails: grouping, daily summaries, quiet hours and "already read" are decided in SQL
 * (notification_mail_collect), so nothing is loaded here and two runners can't mail the same notification twice.
 */
export async function runDigest(deadline = Date.now() + 20_000): Promise<number> {
  let total = 0;
  for (;;) {
    const { data, error } = await admin.rpc("notification_mail_collect", { p_limit: 200 });
    if (error) throw new Error(error.message);
    total += (data as number) ?? 0;
    if (((data as number) ?? 0) < 200 || Date.now() > deadline - 5_000) return total;
  }
}
