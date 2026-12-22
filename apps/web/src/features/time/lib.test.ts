import { describe, expect, it } from "vitest";
import { addDays, clock, hm, leaveDays, parseDuration, toCsv, weekOf } from "./lib";

describe("parseDuration", () => {
  it("reads the ways people type durations", () => {
    expect(parseDuration("1h30")).toBe(90);
    expect(parseDuration("1 h 30")).toBe(90);
    expect(parseDuration("1:05")).toBe(65);
    expect(parseDuration("45m")).toBe(45);
    expect(parseDuration("45 min")).toBe(45);
    expect(parseDuration("1,5h")).toBe(90);
    expect(parseDuration("2h")).toBe(120);
    expect(parseDuration("30")).toBe(30);
    expect(parseDuration("1.5", "h")).toBe(90);
    expect(parseDuration("8", "h")).toBe(480);
  });
  it("rejects nonsense and more than a day", () => {
    for (const s of ["", "abc", "1h99", "-5", "25h", "1:75"]) expect(parseDuration(s)).toBeNull();
  });
});

describe("formatting", () => {
  it("prints clocks and hours", () => {
    expect(clock(0)).toBe("0:00:00");
    expect(clock(3_723_400)).toBe("1:02:03");
    expect(clock(-5000)).toBe("0:00:00");
    expect(hm(95)).toBe("1:35");
  });
  it("defuses spreadsheet formulas and quotes separators", () => {
    expect(toCsv([["=SUM(A1)", "a,b", 'say "hi"', 3, true, null]])).toBe(`'=SUM(A1),"a,b","say ""hi""",3,true,`);
  });
});

describe("calendar", () => {
  it("finds the Monday of a week, across months", () => {
    expect(weekOf("2026-12-20")).toBe("2026-12-14"); // Sunday
    expect(weekOf("2026-12-21")).toBe("2026-12-21");
    expect(weekOf("2027-01-01")).toBe("2026-12-28");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
  });
  it("counts working days of leave, half days included", () => {
    expect(leaveDays("2026-12-21", "2026-12-27", false, false)).toBe(5);
    expect(leaveDays("2026-12-21", "2026-12-21", true, false)).toBe(0.5);
    expect(leaveDays("2026-12-21", "2026-12-23", true, true)).toBe(2);
    expect(leaveDays("2026-12-26", "2026-12-27", false, false)).toBe(0);
  });
});
