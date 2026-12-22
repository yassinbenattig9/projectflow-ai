import { admin } from "../lib/ctx.js";

/** Deletes Storage objects whose attachment row is gone (parent deleted). Runs hourly in the API process. */
export async function sweepOrphans(): Promise<number> {
  const { data, error } = await admin.rpc("storage_orphans", { p_limit: 500 });
  if (error) throw error;
  const names = (data as { name: string }[]).map((r) => r.name);
  if (!names.length) return 0;
  const { error: rmError } = await admin.storage.from("attachments").remove(names);
  if (rmError) throw rmError;
  return names.length;
}

// shortcut: in-process timer; with several API instances, move it to one scheduled job (cron, queue).
export function startStorageGc() {
  const run = () => sweepOrphans()
    .then((n) => n && console.info(`storage-gc: removed ${n} orphaned file(s)`))
    .catch((e) => console.error("storage-gc failed", e instanceof Error ? e.message : e));
  setTimeout(run, 60_000).unref();
  setInterval(run, 60 * 60_000).unref();
}
