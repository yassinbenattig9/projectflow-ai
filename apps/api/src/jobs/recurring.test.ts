import { describe, expect, it, vi } from "vitest";

vi.mock("../lib/ctx.js", () => ({ admin: {} }));
const { runRecurring } = await import("./recurring.js");
const later = () => Date.now() + 60_000;

describe("runRecurring", () => {
  it("goes on while batches are full, and stops at the deadline", async () => {
    const sizes = [200, 200, 3];
    const batch = vi.fn(async () => ({ created: sizes.shift()!, failed: 0 }));
    expect(await runRecurring(later(), batch)).toEqual({ created: 403, failed: 0 });
    const slow = vi.fn(async () => ({ created: 200, failed: 0 }));
    await runRecurring(Date.now(), slow);
    expect(slow).toHaveBeenCalledTimes(1);
  });
  it("reports failures without looping on them", async () => {
    const batch = vi.fn(async () => ({ created: 0, failed: 200 }));
    await expect(runRecurring(later(), batch)).rejects.toThrow(/200 repeating tasks/);
    expect(batch).toHaveBeenCalledTimes(1);
  });
});
