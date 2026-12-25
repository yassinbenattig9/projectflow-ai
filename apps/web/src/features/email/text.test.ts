import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { setLang } from "../../lib/prefs";
import { checkSummary, jobLabel, reasonText } from "./text";

const r = (o: Partial<Parameters<typeof checkSummary>[0]> = {}) => ({ created: 0, needs_review: 0, ignored: 0, commented: 0, duplicate: 0, failed: 0, error: null, ...o });
afterEach(() => setLang("en"));

describe("email intake text", () => {
  it("summarises a check, in English and French", () => {
    expect(checkSummary(r({ created: 2, commented: 1, needs_review: 1, ignored: 1, duplicate: 4 }))).toBe("5 new, 3 filed, 1 to review");
    expect(checkSummary(r({ duplicate: 3 }))).toBe("No new email");
    expect(checkSummary(r({ needs_review: 1, failed: 2 }))).toBe("1 new, 0 filed, 1 to review · 2 could not be read");
    setLang("fr");
    expect(checkSummary(r({ created: 2, needs_review: 1 }))).toBe("3 nouveaux, 2 classés, 1 à examiner");
  });
  it("names every job the server runs", () => {
    for (const [, job] of readFileSync("../api/src/jobs/runner.ts", "utf8").matchAll(/name: "([a-z-]+)", everyS/g)) expect(jobLabel(job!)).not.toBe(job);
  });
  it("translates the fixed reasons the database and the heuristic store", () => {
    setLang("fr");
    expect(reasonText("Sender could not be verified")).toBe("L’expéditeur n’a pas pu être vérifié");
    expect(reasonText("Automatic reply, not processed.")).toBe("Réponse automatique, non traitée.");
    expect(reasonText("Looks like an automated message or a newsletter.")).toBe("Semble être un message automatique ou une lettre d’information.");
    expect(reasonText("Could not add the reply to the ticket: closed")).toBe("Impossible d’ajouter la réponse au ticket : closed");
  });
});
