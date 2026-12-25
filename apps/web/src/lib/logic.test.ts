import { describe, expect, it } from "vitest";
import { setLang } from "./prefs";
setLang("en"); // expectations below are the English formats
import { rankBetween } from "../pages/app/Board";
import { duration, slaState, slaText } from "./data";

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
    expect(slaState(base, Date.parse("2026-01-01T11:40:00Z"))!.tone).toContain("queued");
  });
  it("uses resolution time when resolved", () => {
    expect(slaState({ ...base, status: "resolved", resolved_at: "2026-01-01T10:30:00Z" }, Date.parse("2026-02-01T00:00:00Z"))!.breached).toBe(false);
  });
});

describe("slaText", () => {
  const open = { created_at: "2026-01-01T00:00:00Z", resolution_due: "2026-01-11T00:00:00Z", resolved_at: null, status: "in_progress" as const };
  const at = (iso: string, x: object = {}) => slaText({ ...open, ...x }, Date.parse(iso));
  it("says how late or how long is left", () => {
    expect(at("2026-01-13T05:00:00Z")).toEqual({ text: "2d late", tone: "late" });
    expect(at("2026-01-10T20:30:00Z")).toEqual({ text: "3h left", tone: "soon" });
    expect(at("2026-01-06T12:00:00Z")).toEqual({ text: "4d", tone: "ok" });
    expect(at("2026-01-11T00:00:20Z")?.text).toBe("<1m late");
  });
  it("stops the clock when the ticket ends", () => {
    expect(at("2026-06-01T00:00:00Z", { status: "resolved", resolved_at: "2026-01-02T00:00:00Z" })).toEqual({ text: "On time", tone: "ok" });
    expect(at("2026-06-01T00:00:00Z", { status: "resolved", resolved_at: "2026-01-12T01:00:00Z" })?.text).toBe("1d late");
    expect(at("2026-06-01T00:00:00Z", { status: "cancelled" })).toBeNull();
    expect(at("2026-01-02T00:00:00Z", { resolution_due: null })).toBeNull();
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
