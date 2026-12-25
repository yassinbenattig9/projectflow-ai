import { describe, expect, it, vi } from "vitest";
vi.mock("../lib/ctx.js", () => ({ admin: {}, env: {} }));
vi.mock("../lib/stripe.js", () => ({ cancelSubscription: vi.fn() }));
const { runPurge } = await import("./purge.js");

function fake(over: object = {}) {
  const log: string[] = [];
  let files = ["a", "b"], batches = 3;
  return { log, store: {
    due: async () => ["org"], files: async () => files.slice(0, 1),
    removeFiles: async (n: string[]) => { log.push(`rm ${n}`); files = files.slice(1); },
    purge: async () => { log.push("rows"); return --batches === 0; },
    cancelSubscription: async () => { log.push("cancel"); }, ...over,
  } };
}

describe("runPurge", () => {
  it("cancels the subscription, then files, then rows until nothing is left", async () => {
    const { log, store } = fake();
    expect(await runPurge(5_000, store)).toBe(1);
    expect(log).toEqual(["cancel", "rm a", "rm b", "rows", "rows", "rows"]);
  });
  it("touches nothing when the subscription can't be cancelled, and goes on with the next workspace", async () => {
    const { log, store } = fake({ due: async () => ["bad", "org"], cancelSubscription: async (o: string) => { if (o === "bad") throw new Error("no"); } });
    await expect(runPurge(5_000, store)).rejects.toThrow("bad: no");
    expect(log.length).toBe(5);
  });
  it("stops when files don't go away", async () => {
    const { log, store } = fake({ removeFiles: async () => {} });
    await expect(runPurge(5_000, store)).rejects.toThrow("files could not be deleted");
    expect(log).not.toContain("rows");
  });
});
