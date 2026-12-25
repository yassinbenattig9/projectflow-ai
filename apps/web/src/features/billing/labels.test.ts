import { afterEach, expect, it } from "vitest";
import { setLang } from "../../lib/prefs";
import { daysLeft, euros } from "./labels";
import { PLANS, quote } from "./plans";

afterEach(() => setLang("en"));

it("quotes the whole bill", () => {
  const plan = (k: string) => PLANS.find((p) => p.key === k)!;
  expect(quote(plan("team"), 12, "month")).toBe(18000);
  expect(quote(plan("business"), 12, "year")).toBe(345600);
  expect(quote(plan("enterprise"), 12, "month")).toBeNull();
  setLang("fr");
  expect(euros(18000).replace(/\s/g, " ")).toBe("180 €");
  expect(euros(18050).replace(/\s/g, " ")).toBe("180,50 €");
});

it("counts the last day of a trial as one, never below zero", () => {
  const end = "2026-12-31T12:00:00Z", at = (s: string) => daysLeft(end, Date.parse(s));
  expect([at("2026-12-26T12:00:00Z"), at("2026-12-31T11:00:00Z"), at("2027-01-02T00:00:00Z")]).toEqual([5, 1, 0]);
});
