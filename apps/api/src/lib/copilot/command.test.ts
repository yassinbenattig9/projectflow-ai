import { describe, expect, it } from "vitest";
import { fromWords, judge, keywordPriority, parseCommand } from "./command";

describe("parseCommand", () => {
  it.each([
    ["add check the VPN logs to my ticket about VPN", { kind: "task", title: "check the VPN logs", ticket: "VPN" }],
    ["Remind me to order toner, it's urgent.", { kind: "task", title: "order toner", ticket: null }],
    ["add a task to TCK-243: call the supplier", { kind: "task", title: "call the supplier", ticket: "243" }],
    ["add a task to ticket 243 to call the supplier", { kind: "task", title: "call the supplier", ticket: "243" }],
    ["add renew the certificate to my tasks", { kind: "task", title: "renew the certificate", ticket: null }],
    ["add backup check to my ticket", { kind: "task", title: "backup check", ticket: "" }],
    ["ajoute vérifier les logs VPN à mon ticket sur le VPN", { kind: "task", title: "vérifier les logs VPN", ticket: "VPN" }],
    ["Rappelle-moi de commander du toner, c'est urgent", { kind: "task", title: "commander du toner", ticket: null }],
    ["ajoute une tâche au ticket 243 : appeler le fournisseur", { kind: "task", title: "appeler le fournisseur", ticket: "243" }],
    ["ajoute relancer le fournisseur à mes tâches", { kind: "task", title: "relancer le fournisseur", ticket: null }],
  ])("%s", (said, want) => expect(parseCommand(said)).toMatchObject(want));

  it("reads notes and comments, internal only when said", () => {
    expect(parseCommand("add a note to my ticket about the printer: I restarted the spooler")).toEqual({ kind: "comment", ticket: "printer", body: "I restarted the spooler", internal: false });
    expect(parseCommand("add an internal note to TCK-12: customer called back")).toEqual({ kind: "comment", ticket: "12", body: "customer called back", internal: true });
    expect(parseCommand("ajoute une note interne au ticket 243 : le client a rappelé")).toEqual({ kind: "comment", ticket: "243", body: "le client a rappelé", internal: true });
    expect(parseCommand("ajoute un commentaire sur mon ticket VPN : toujours en panne")).toMatchObject({ kind: "comment", ticket: "VPN", internal: false });
  });

  it("leaves questions to the model", () => {
    expect(parseCommand("what's urgent today?")).toBeNull();
    expect(parseCommand("summarize my tickets")).toBeNull();
  });
});

describe("criticality", () => {
  it("reads urgency from the words, in both languages", () => {
    expect(keywordPriority("prod is down")).toBe("critical");
    expect(keywordPriority("order toner, it's urgent")).toBe("high");
    expect(keywordPriority("je suis bloqué")).toBe("high");
    expect(keywordPriority("tidy the wiki, no rush")).toBe("low");
    expect(keywordPriority("rien de pressé, pas urgent")).toBe("low");
    expect(keywordPriority("the VPN is down for the whole team")).toBe("critical");
    expect(keywordPriority("call the supplier")).toBe("normal");
    expect(fromWords("c'est urgent", "fr").why).toMatch(/urgence/);
  });

  it("sets the due date from the priority", () => {
    expect(judge({ text: "order toner asap", today: "2026-12-22", lang: "en" })).toEqual({ priority: "high", due_date: "2026-12-23", why: "High: you flagged it as urgent." });
    expect(judge({ text: "tidy up", today: "2026-12-22", lang: "en" }).due_date).toBe("2026-12-25");
  });

  it("raises the priority to what the linked ticket demands, and says why", () => {
    const ticket = { ref: "TCK-0042", priority: "high" as const, resolution_due: "2026-12-30T10:00:00Z" };
    expect(judge({ text: "check logs", today: "2026-12-22", lang: "en", ticket })).toMatchObject({ priority: "high", why: "High: TCK-0042 is high priority." });
    const late = { ...ticket, priority: "normal" as const, resolution_due: "2026-12-21T10:00:00Z" };
    expect(judge({ text: "check logs", priority: "low", why: "minor", today: "2026-12-22", lang: "fr", ticket: late }))
      .toEqual({ priority: "critical", due_date: "2026-12-22", why: "Critique: le délai de résolution de TCK-0042 est dépassé." });
    // a model's higher judgement is kept, and the due date never lands after the ticket's deadline
    const soon = { ...ticket, priority: "low" as const, resolution_due: "2026-12-24T10:00:00Z" };
    expect(judge({ text: "x", priority: "normal", why: "Normal: routine check", today: "2026-12-22", lang: "en", ticket: soon, due_date: "2027-01-10" }))
      .toEqual({ priority: "normal", due_date: "2026-12-24", why: "Normal: routine check" });
  });
});
