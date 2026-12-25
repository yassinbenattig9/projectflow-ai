import { expect, it } from "vitest";
import type { Entry } from "../admin/auditText";
import { securityText } from "./auditText";

it("words account events and settings, and leaves other entries alone", () => {
  const say = (e: Partial<Entry>) => securityText({ entity: "security", action: "signed_in", actor_id: "a", entity_id: "b", before: null, after: null, ...e } as Entry, (id) => ({ a: "Ana", b: "Bo" })[String(id)] ?? null);
  expect(say({ action: "mfa_reset" })).toBe("Ana reset the two-step verification of Bo");
  expect(say({ action: "sign_in_failed", actor_id: null, entity_id: "gone" })).toBe("Wrong password for the account of former member");
  expect(say({ entity: "security_settings", before: { mfa_required_from: null }, after: { mfa_required_from: "2027-01-02T12:00:00Z" } })).toContain("January 2, 2027");
  expect(say({ entity: "security_settings", before: { mfa_required_from: null }, after: { mfa_required_from: null, audit_retention_days: 365 } })).toContain("365 days");
  expect(say({ entity: "teams", action: "update" })).toBeNull();
});
