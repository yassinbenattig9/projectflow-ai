import { describe, expect, it } from "vitest";
import { BOUNDS, analysisHeuristic, clamp, guessPriority, median, triageHeuristic } from "./heuristics.js";

const apps = [{ id: "a-sage", name: "Sage" }, { id: "a-vpn", name: "VPN & Network" }];
const types = [
  { id: "t-calc", name: "Calculation error", application_id: "a-sage", default_minutes: 90 },
  { id: "t-login", name: "Login problem", application_id: "a-sage", default_minutes: 20 },
  { id: "t-vpn", name: "VPN connection", application_id: "a-vpn", default_minutes: 25 },
];

describe("triageHeuristic", () => {
  it("matches application and type words", () => {
    const r = triageHeuristic("Sage gives a calculation error on payroll", apps, types);
    expect(r.intervention_type_id).toBe("t-calc");
    expect(r.application_id).toBe("a-sage");
    expect(r.priority).toBe("critical");
  });
  it("returns nulls when nothing matches", () => {
    const r = triageHeuristic("My chair is squeaky", apps, types);
    expect(r.intervention_type_id).toBeNull();
    expect(r.confidence).toBeLessThan(0.2);
  });
  it("handles accents and vpn wording", () => {
    expect(triageHeuristic("Le VPN se déconnecte, connection perdue", apps, types).intervention_type_id).toBe("t-vpn");
  });
});

describe("helpers", () => {
  it("guesses priority", () => {
    expect(guessPriority("no rush, just a question")).toBe("low");
    expect(guessPriority("import fails")).toBe("high");
    expect(guessPriority("hello")).toBe("normal");
  });
  it("median", () => {
    expect(median([])).toBeNull();
    expect(median([5, 1, 3])).toBe(3);
    expect(median([1, 2, 3, 4])).toBe(3);
  });
  it("clamps to spec bounds", () => {
    expect(clamp(1, BOUNDS.ticketMinutes)).toBe(5);
    expect(clamp(99999, BOUNDS.ticketMinutes)).toBe(2400);
    expect(clamp(0.1, BOUNDS.taskHours)).toBe(0.25);
  });
  it("fallback analysis is internally consistent", () => {
    const a = analysisHeuristic("CRM", "A CRM");
    expect(a.tasks.length).toBeGreaterThan(3);
    expect(a.estimated_days).toBeGreaterThan(0);
  });
});
