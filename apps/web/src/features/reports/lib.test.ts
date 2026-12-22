import { afterEach, describe, expect, it } from "vitest";
import { setLang } from "../../lib/prefs";
import { deltaOf, fmtPct, headline, insight, pctChange, previousRange, rangeOf } from "./lib";

afterEach(() => setLang("en"));

describe("date ranges", () => {
  it("turns presets into inclusive day ranges ending today", () => {
    const today = "2026-03-18";
    expect(rangeOf({ preset: "7d" }, today)).toEqual({ from: "2026-03-12", to: today });
    expect(rangeOf({ preset: "30d" }, today)).toEqual({ from: "2026-02-17", to: today });
    expect(rangeOf({ preset: "mtd" }, today)).toEqual({ from: "2026-03-01", to: today });
    expect(rangeOf({ preset: "qtd" }, "2026-05-10")).toEqual({ from: "2026-04-01", to: "2026-05-10" });
    expect(rangeOf({ preset: "ytd" }, today)).toEqual({ from: "2026-01-01", to: today });
    expect(rangeOf({}, today)).toEqual({ from: "2026-02-17", to: today }); // default: last 30 days
  });
  it("keeps a valid custom range (swapped if reversed) and ignores a broken one", () => {
    expect(rangeOf({ preset: "custom", from: "2026-01-05", to: "2026-01-11" }, "2026-03-18")).toEqual({ from: "2026-01-05", to: "2026-01-11" });
    expect(rangeOf({ preset: "custom", from: "2026-01-11", to: "2026-01-05" }, "2026-03-18")).toEqual({ from: "2026-01-05", to: "2026-01-11" });
    expect(rangeOf({ preset: "custom", from: "nope", to: "2026-01-05" }, "2026-03-18")).toEqual({ from: "2026-02-17", to: "2026-03-18" });
  });
  it("compares with the equal-length period just before, across month ends", () => {
    expect(previousRange("2026-03-02", "2026-03-08")).toEqual({ from: "2026-02-23", to: "2026-03-01" });
    expect(previousRange("2026-03-01", "2026-03-31")).toEqual({ from: "2026-01-29", to: "2026-02-28" });
  });
});

describe("insights", () => {
  it("computes relative change, or nothing without a base", () => {
    expect(pctChange(82, 100)).toBeCloseTo(-18);
    expect(pctChange(5, 0)).toBeNull();
    expect(pctChange(null, 4)).toBeNull();
  });
  it("says whether a move is good for the metric", () => {
    expect(insight("Resolution time", 82, 100, "down")).toEqual({ text: "Resolution time improved 18% vs the previous period", tone: "good" });
    expect(insight("Resolution time", 118, 100, "down")).toEqual({ text: "Resolution time worsened 18% vs the previous period", tone: "bad" });
    expect(insight("Tickets resolved", 102, 100, "up").tone).toBe("flat");
    expect(insight("SLA compliance", 91.5, 87.5, "up", { points: true })).toEqual({ text: "SLA compliance improved 4 points vs the previous period", tone: "good" });
    expect(insight("Satisfaction", 4, null, "up").tone).toBe("none");
    expect(insight("Satisfaction", null, 4, "up").text).toBe("No data for satisfaction in this period");
  });
  it("leads with what got worse, then what improved", () => {
    const good = insight("Resolution time", 80, 100, "down"), bad = insight("SLA compliance", 80, 90, "up", { points: true });
    expect(headline([good, bad])).toBe(bad);
    expect(headline([insight("A", 100, 100, "up"), good])).toBe(good);
  });
  it("formats deltas with a sign and the right tone", () => {
    expect(deltaOf(120, 100, "down")).toEqual({ text: "+20% vs previous", tone: "bad", dir: "up" });
    expect(deltaOf(80, 100, "none")).toMatchObject({ tone: "flat", dir: "down" });
    expect(insight("Tickets created", 185, 100, "none")).toEqual({ text: "Tickets created rose 85% vs the previous period", tone: "flat" });
    expect(deltaOf(91.5, 90, "up", true)).toEqual({ text: "+1.5 pts vs previous", tone: "good", dir: "up" });
    expect(deltaOf(5, null, "up").text).toBe("");
  });
  it("writes French numbers", () => {
    setLang("fr");
    expect(insight("Délai de résolution", 82, 100, "down").text).toBe("Délai de résolution : en amélioration de 18 % par rapport à la période précédente");
    expect(fmtPct(66.7, 1).replace(/\s/g, " ")).toBe("66,7 %");
    expect(deltaOf(91.5, 90, "up", true).text.replace(/\s/g, " ")).toBe("+1,5 pts vs période précédente");
  });
});
