import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { NOTIFY_TYPES, groupedFor } from "./notifyTypes";

const migrations = join(__dirname, "../../../../../supabase/migrations");

/** Literal types passed as the third argument of public.notify(...) or public.notify_leads(...). */
function emitted() {
  const out = new Set<string>();
  const arg = String.raw`[^,()]+(?:\([^()]*\))?`;
  const re = new RegExp(String.raw`public\.notify(?:_leads)?\(\s*${arg}\s*,\s*${arg}\s*,\s*'([a-z_]+)'`, "g");
  for (const f of readdirSync(migrations)) for (const m of readFileSync(join(migrations, f), "utf8").matchAll(re)) out.add(m[1]!);
  return out;
}

describe("notification preferences", () => {
  it("list every type the database emits", () => {
    const listed = new Set(NOTIFY_TYPES.map((x) => x.type));
    const found = emitted();
    expect(found.size).toBeGreaterThan(10);
    expect([...found].filter((x) => !listed.has(x))).toEqual([]);
  });
  it("list each type once", () => {
    expect(NOTIFY_TYPES.map((x) => x.type)).toEqual([...new Set(NOTIFY_TYPES.map((x) => x.type))]);
  });
  it("promise the same email defaults as the database", () => {
    const sql = readFileSync(join(migrations, "20261224000350_mail.sql"), "utf8");
    const list = /p_type in \(([^)]*)\)/.exec(sql.slice(sql.indexOf("function public.notify_email_default")))![1]!.match(/[a-z_]+/g)!;
    expect(NOTIFY_TYPES.filter((x) => x.email).map((x) => x.type).sort()).toEqual([...list].sort());
  });
  it("show each role only the types that can reach it", () => {
    const types = (me: { isStaff: boolean; isLead: boolean }) => groupedFor(me).flatMap(([, xs]) => xs.map((x) => x.type));
    expect(types({ isStaff: true, isLead: true })).toHaveLength(NOTIFY_TYPES.length);
    const requester = types({ isStaff: false, isLead: false });
    expect(requester).toContain("ticket_status");
    expect(requester).not.toContain("ticket_assigned");
    expect(requester).not.toContain("leave_requested");
    expect(types({ isStaff: true, isLead: false })).toContain("ticket_assigned");
    expect(types({ isStaff: true, isLead: false })).not.toContain("timesheet_submitted");
  });
});
