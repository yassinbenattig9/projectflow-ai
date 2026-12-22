import { afterEach, describe, expect, it } from "vitest";
import { setLang } from "../../lib/prefs";
import { TEMPLATES, describeRule, problems, toRow, type Vocab } from "./model";

const vocab: Vocab = {
  people: [{ id: "u1", name: "Karim Haddad", role: "agent" }], apps: [], types: [],
  teams: [{ id: "t1", name: "Infrastructure" }], projects: [], labels: [],
};
afterEach(() => setLang("en"));

describe("automation model", () => {
  it("reads a rule as a sentence, in English and French", () => {
    const rule = { trigger: { type: "ticket_status_changed" as const, to: "resolved" }, match: "all" as const,
      conditions: [{ field: "priority" as const, op: "is" as const, value: ["high", "critical"] }],
      actions: [{ type: "assign_team" as const, team: "t1" }, { type: "notify" as const, to: ["managers"] }] };
    expect(describeRule(rule, vocab)).toEqual({
      when: "a ticket changes status to resolved",
      when_: "the priority is High or Critical",
      then: "assign it to the least busy member of Infrastructure, then notify managers",
    });
    setLang("fr");
    expect(describeRule(rule, vocab).then).toBe("l’assigner au membre le moins chargé de Infrastructure, puis notifier les managers");
  });

  it("ships templates that are complete except for choices only the org can make", () => {
    for (const x of TEMPLATES) {
      const d = { ...x.draft(), enabled: true };
      expect(problems(d), x.key).toEqual(x.key === "network" ? ["Finish every action: one is missing its choice."] : []);
    }
  });

  it("stores only the keys the database accepts", () => {
    const row = toRow({ name: "  Nudge  ", enabled: true, match: "all", trigger: { type: "ticket_idle", hours: 72, from: null },
      conditions: [{ field: "assignee", op: "is_empty", value: ["x"] }], actions: [{ type: "notify", to: ["assignee"], message: "  " }] });
    expect(row).toEqual({ name: "Nudge", enabled: true, match: "all", trigger: { type: "ticket_idle", hours: 72 },
      conditions: [{ field: "assignee", op: "is_empty" }], actions: [{ type: "notify", to: ["assignee"] }] });
  });
});

describe("rule names", () => {
  it("translate while they still carry a template's name, and stay as written once renamed", async () => {
    const { ruleName } = await import("./model");
    setLang("fr");
    expect(ruleName("Network issues go to a team")).toBe("Les problèmes réseau vont à une équipe");
    expect(ruleName("Our own rule")).toBe("Our own rule");
  });
});
