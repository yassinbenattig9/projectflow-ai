import { afterEach, describe, expect, it } from "vitest";
import { setLang } from "../../lib/prefs";
import { actionText, details, entityOf, subject, type Entry } from "./auditText";

const names: Record<string, string> = { u1: "Karim Haddad", a1: "Sage" };
const nameOf = (id: unknown) => names[String(id)] ?? null;
const entry = (x: Partial<Entry>): Entry => ({ id: 1, actor_id: null, action: "update", entity: "x", entity_id: null, before: null, after: null, created_at: "2026-12-01T10:00:00Z", ...x });

afterEach(() => setLang("en"));

describe("audit sentences", () => {
  it("maps the other features' tables and short names to one kind", () => {
    expect(entityOf("timesheet_weeks").key).toBe("timesheets");
    expect(entityOf("timesheet").key).toBe("timesheets");
    expect(entityOf("leave_requests").key).toBe("leave");
    expect(entityOf("kb_article").key).toBe("kb");
    expect(entityOf("projects").noun()).toBe("project");
    expect(entityOf("tasks").noun()).toBe("task");
  });

  it("renders unknown entities and actions generically", () => {
    const k = entityOf("expense_reports");
    expect(k.noun()).toBe("expense report");
    expect(actionText("approve")).toBe("approve");
    const e = entry({ entity: "expense_reports", before: { title: "Trip", status: "draft", amount: 10 }, after: { title: "Trip", status: "submitted", amount: 12 } });
    expect(subject(e, nameOf)).toBe("Trip");
    expect(details(e, nameOf)).toEqual([
      { k: "status", label: "status", from: "draft", to: "submitted" },
      { k: "amount", label: "amount", from: "10", to: "12" },
    ]);
  });

  it("names people and catalog items, and skips ids and bookkeeping", () => {
    const e = entry({ entity: "user_skills", entity_id: "u1:a1", before: { level: 2, user_id: "u1", updated_at: "x" }, after: { level: 4, user_id: "u1", updated_at: "y" } });
    expect(subject(e, nameOf)).toBe("Karim Haddad on Sage");
    expect(details(e, nameOf).map((d) => d.k)).toEqual(["level"]);
    const leave = entry({ entity: "leave_requests", action: "insert", after: { user_id: "nobody", starts_on: "2026-12-24", ends_on: "2026-12-26" } });
    expect(subject(leave, nameOf)).toMatch(/^former member, /);
  });

  it("speaks French", () => {
    setLang("fr");
    expect(actionText("update")).toBe("a modifié");
    expect(entityOf("sla_policies").noun()).toBe("Politique SLA");
  });
});
