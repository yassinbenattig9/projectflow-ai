import { admin } from "../lib/ctx.js";
import { cancelSubscription } from "../lib/stripe.js";

/** What a purge does outside itself; the test replaces it. */
export interface PurgeStore {
  due(): Promise<string[]>;
  files(org: string): Promise<string[]>;
  removeFiles(names: string[]): Promise<void>;
  /** One batch of rows; true once the workspace is gone. */
  purge(org: string): Promise<boolean>;
  cancelSubscription(org: string): Promise<unknown>;
}

const rpc = async (fn: string, args?: Record<string, unknown>) => {
  const { data, error } = await admin.rpc(fn, args);
  if (error) throw new Error(error.message);
  return data as unknown;
};
const store: PurgeStore = {
  due: async () => (await rpc("workspaces_to_purge") as { org_id: string }[]).map((r) => r.org_id),
  files: async (org) => (await rpc("workspace_files", { p_org: org }) as { name: string }[]).map((r) => r.name),
  removeFiles: async (names) => {
    const { error } = await admin.storage.from("attachments").remove(names);
    if (error) throw error;
  },
  purge: async (org) => await rpc("purge_workspace", { p_org: org }) as boolean,
  cancelSubscription,
};

/**
 * Erases workspaces whose 14 days are over: subscription first (nobody pays for a workspace that is gone), then files, then rows.
 * Every step can be repeated, so running out of time is fine: the next run goes on from there. One failure doesn't stop the others.
 */
export async function runPurge(budgetMs = 30_000, s: PurgeStore = store): Promise<number> {
  const stop = Date.now() + budgetMs;
  const errors: string[] = [];
  let gone = 0;
  for (const org of await s.due()) {
    try {
      if (Date.now() > stop) break;
      await s.cancelSubscription(org);
      let before = "";
      for (let names = await s.files(org); names.length && Date.now() < stop; names = await s.files(org)) {
        if (names[0] === before) throw new Error("files could not be deleted");
        before = names[0]!;
        await s.removeFiles(names);
      }
      let done = false;
      while (!done && Date.now() < stop) done = await s.purge(org);
      if (done) { gone++; console.info(`purge: workspace ${org} erased`); }
    } catch (e) { errors.push(`${org}: ${e instanceof Error ? e.message : String(e)}`); }
  }
  if (errors.length) throw new Error(`purge failed for ${errors.join("; ")}`);
  return gone;
}
