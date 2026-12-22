import { describe, expect, it } from "vitest";
import { setLang } from "./prefs";
setLang("en"); // expectations below are the English formats
import { rankBetween } from "../pages/app/Board";
import { duration, slaState } from "./data";

describe("rankBetween", () => {
  it("places items between, before and after neighbours", () => {
    expect(rankBetween()).toBe(1000);
    expect(rankBetween(undefined, 1000)).toBe(0);
    expect(rankBetween(1000)).toBe(2000);
    expect(rankBetween(1000, 2000)).toBe(1500);
  });
  it("keeps order after many inserts at the same spot", () => {
    let lo = 1000, hi = 2000;
    for (let i = 0; i < 40; i++) { const r = rankBetween(lo, hi); expect(r).toBeGreaterThan(lo); expect(r).toBeLessThan(hi); hi = r; }
  });
});

describe("slaState", () => {
  const base = { created_at: "2026-01-01T10:00:00Z", resolution_due: "2026-01-01T12:00:00Z", resolved_at: null, status: "in_progress" as const };
  it("reports share of window used", () => {
    const s = slaState(base, Date.parse("2026-01-01T11:00:00Z"))!;
    expect(s.used).toBeCloseTo(0.5);
    expect(s.breached).toBe(false);
  });
  it("flags breaches and warnings", () => {
    expect(slaState(base, Date.parse("2026-01-01T13:00:00Z"))!.breached).toBe(true);
    expect(slaState(base, Date.parse("2026-01-01T11:40:00Z"))!.tone).toBe("#e0a13a");
  });
  it("uses resolution time when resolved", () => {
    expect(slaState({ ...base, status: "resolved", resolved_at: "2026-01-01T10:30:00Z" }, Date.parse("2026-02-01T00:00:00Z"))!.breached).toBe(false);
  });
});

describe("duration", () => {
  it("formats minutes", () => {
    expect(duration(null)).toBe("—");
    expect(duration(45)).toBe("45m");
    expect(duration(90)).toBe("1h 30m");
    expect(duration(120)).toBe("2h");
    expect(duration(60 * 36)).toBe("1.5d");
  });
});
