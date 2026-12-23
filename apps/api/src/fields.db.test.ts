/** Custom request fields: leads define them, values follow the ticket's RLS, types and required fields are enforced. */
import type { Transaction } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { ALICE, KARIM, LEILA, ORG, SAMI, as, asMany, bootDb, db, fails, one } from "./test/db";

beforeAll(bootDb, 120_000);

const SAGE = "20000000-0000-4000-a000-000000000001", SAP = "20000000-0000-4000-a000-000000000002";
const OTHER = "00000000-0000-4000-a000-0000000000fd", BOB = "10000000-0000-4000-a000-0000000000fd";
const OPTS = JSON.stringify([{ value: "paris", label: "Paris", label_fr: "Paris" }, { value: "lyon", label: "Lyon" }]);

/** Fields used by the tests (inserted as a lead, so the guard trigger and RLS run). */
async function defs(tx: Transaction) {
  const add = async (key: string, type: string, extra: Record<string, unknown> = {}) =>
    (await one<{ id: string }>(tx, `insert into public.field_defs (org_id, key, label, type, options, required, application_id)
      values ($1, $2, $2, $3, $4, $5, $6) returning id`,
      [ORG, key, type, extra.options ?? "[]", extra.required ?? false, extra.app ?? null])).id;
  return {
    site: await add("site", "select", { options: OPTS, required: true }),
    qty: await add("qty", "number"),
    when: await add("needed_by", "date"),
    tags: await add("tags", "multi_select", { options: OPTS }),
    who: await add("for_whom", "user"),
    ok: await add("confirm", "checkbox"),
    sapOnly: await add("sap_client", "text", { app: SAP }),
  };
}
const attempt = async (tx: Transaction, sql: string, params: unknown[] = []) => {
  await tx.exec("savepoint s");
  try { await tx.query(sql, params); await tx.exec("release savepoint s"); return "ok"; }
  catch (e) { await tx.exec("rollback to savepoint s"); return String(e); }
};
const create = (tx: Transaction, fields: Record<string, unknown>, app: string | null = SAGE) =>
  one<{ id: string }>(tx, `select public.create_ticket_with_fields($1, 'Payroll run stops', 'Since this morning payroll stops at 63%.', 'normal', $2, null, $3) id`,
    [ORG, app, JSON.stringify(fields)]);

describe("custom fields", () => {
  it("lets leads create, edit, reorder and deactivate fields; members see active ones only", () => asMany(async (tx, become) => {
    await become(LEILA);
    const f = await defs(tx);
    await tx.query(`update public.field_defs set label = 'Office', label_fr = 'Bureau', position = 3 where id = $1`, [f.site]);
    await tx.query(`update public.field_defs set is_active = false where id = $1`, [f.qty]);
    expect((await one<{ n: number }>(tx, `select count(*)::int n from public.field_defs where org_id = $1`, [ORG])).n).toBe(7);
    await become(ALICE);
    const seen = (await tx.query<{ key: string }>(`select key from public.field_defs order by key`)).rows.map((r) => r.key);
    expect(seen).toEqual(["confirm", "for_whom", "needed_by", "sap_client", "site", "tags"]);
  }));

  it("refuses field definitions from requesters and agents", async () => {
    for (const who of [ALICE, KARIM]) {
      await as(who, (tx) => fails(tx.query(`insert into public.field_defs (org_id, key, label, type) values ($1, 'x', 'X', 'text')`, [ORG]), /row-level security/));
    }
    await asMany(async (tx, become) => {
      await become(LEILA);
      const { id } = await one<{ id: string }>(tx, `insert into public.field_defs (org_id, key, label, type) values ($1, 'x', 'X', 'text') returning id`, [ORG]);
      await become(KARIM);
      expect((await tx.query(`update public.field_defs set label = 'Y' where id = $1 returning id`, [id])).rows).toEqual([]);
      expect((await tx.query(`delete from public.field_defs where id = $1 returning id`, [id])).rows).toEqual([]);
    });
  });

  it("validates definitions: options for selects, unique keys, the org's applications only", () => as(LEILA, async (tx) => {
    const ins = (key: string, type: string, options = "[]", app: string | null = null) =>
      attempt(tx, `insert into public.field_defs (org_id, key, label, type, options, application_id) values ($1, $2, 'L', $3, $4, $5)`, [ORG, key, type, options, app]);
    expect(await ins("a", "select")).toMatch(/Add between 1 and 100 options/);
    expect(await ins("b", "select", JSON.stringify([{ value: "x", label: "X" }, { value: "x", label: "Y" }]))).toMatch(/unique/);
    expect(await ins("c", "select", JSON.stringify([{ value: "", label: "X" }]))).toMatch(/value and a label/);
    expect(await ins("Bad Key", "text")).toMatch(/field_defs_key_check/);
    expect(await ins("d", "colour")).toMatch(/field_defs_type_check/);
    expect(await ins("e", "text", "[]", "20000000-0000-4000-a000-0000000000ff")).toMatch(/unknown application|foreign key/);
    expect(await ins("f", "text")).toBe("ok");
    expect(await ins("f", "number")).toMatch(/duplicate key/);
    expect(await ins("f", "number", "[]", SAP)).toBe("ok"); // same key, another scope
  }));

  it("checks every value against the field's type and options", () => asMany(async (tx, become) => {
    await become(LEILA);
    const f = await defs(tx);
    await become(ALICE);
    const { id } = await create(tx, { [f.site]: "paris" });
    const set = (k: string, v: unknown) => attempt(tx, `select public.set_ticket_fields($1, $2)`, [id, JSON.stringify({ [k]: v })]);
    expect(await set(f.qty, "twelve")).toMatch(/Enter a number/);
    expect(await set(f.qty, 12.5)).toBe("ok");
    expect(await set(f.site, "berlin")).toMatch(/Pick one of the listed options/);
    expect(await set(f.tags, ["paris", "nowhere"])).toMatch(/Pick one of the listed options/);
    expect(await set(f.tags, ["lyon", "paris", "lyon"])).toBe("ok");
    expect(await set(f.when, "2026-02-30")).toMatch(/Enter a valid date/);
    expect(await set(f.when, "2026-12-31")).toBe("ok");
    expect(await set(f.who, "10000000-0000-4000-a000-0000000000ff")).toMatch(/Pick a member/);
    expect(await set(f.who, KARIM)).toBe("ok");
    expect(await set(f.ok, "yes")).toMatch(/yes or no/);
    expect(await set(f.ok, true)).toBe("ok");
    expect(await set(f.sapOnly, "100")).toMatch(/does not apply/); // field of another application
    const vals = (await tx.query<{ value: unknown }>(`select value from public.ticket_field_values where ticket_id = $1 and field_id = $2`, [id, f.tags])).rows;
    expect(vals).toEqual([{ value: ["lyon", "paris"] }]);
    await set(f.qty, null);
    expect((await one<{ n: number }>(tx, `select count(*)::int n from public.ticket_field_values where ticket_id = $1`, [id])).n).toBe(5);
  }));

  it("enforces required fields when the ticket is created, atomically", () => asMany(async (tx, become) => {
    await become(LEILA);
    const f = await defs(tx);
    await become(ALICE);
    const before = (await one<{ n: number }>(tx, `select count(*)::int n from public.tickets`)).n;
    await tx.exec("savepoint s");
    await fails(create(tx, { [f.qty]: 3 }), /Fill in every required field/);
    await tx.exec("rollback to savepoint s");
    expect((await one<{ n: number }>(tx, `select count(*)::int n from public.tickets`)).n).toBe(before);
    const { id } = await create(tx, { [f.site]: "lyon" });
    expect(await attempt(tx, `select public.set_ticket_fields($1, $2)`, [id, JSON.stringify({ [f.site]: null })])).toMatch(/required/);
    const t = await one<{ requester_id: string; number: number }>(tx, `select requester_id, number from public.tickets where id = $1`, [id]);
    expect(t.requester_id).toBe(ALICE);
  }));

  it("keeps values exactly as visible as their ticket: own for requesters, the org's for staff, nothing across orgs", () => asMany(async (tx, become) => {
    await become(LEILA);
    const f = await defs(tx);
    await become(ALICE);
    const { id } = await create(tx, { [f.site]: "paris" });
    const count = async () => (await one<{ n: number }>(tx, `select count(*)::int n from public.ticket_field_values where ticket_id = $1`, [id])).n;
    expect(await count()).toBe(1);
    await become(SAMI); // another requester
    expect(await count()).toBe(0);
    expect(await attempt(tx, `insert into public.ticket_field_values (ticket_id, field_id, value) values ($1, $2, '1')`, [id, f.qty])).toMatch(/row-level security|ticket not found|does not apply/);
    expect(await attempt(tx, `select public.set_ticket_fields($1, $2)`, [id, JSON.stringify({ [f.qty]: 1 })])).toMatch(/ticket not found/);
    await become(KARIM); // agent of the org
    expect(await count()).toBe(1);
    expect(await attempt(tx, `select public.set_ticket_fields($1, $2)`, [id, JSON.stringify({ [f.qty]: 4 })])).toBe("ok");

    await tx.exec("reset role");
    await tx.query(`select set_config('request.jwt.claims', '', true)`);
    await tx.query(`insert into public.organizations (id, name, slug) values ($1, 'Beta', 'beta-fields')`, [OTHER]);
    await tx.query(`insert into auth.users (id, email) values ($1, 'bob@beta-fields.test')`, [BOB]);
    await tx.query(`insert into public.profiles (id, full_name) values ($1, 'Bob') on conflict do nothing`, [BOB]);
    await tx.query(`insert into public.memberships (org_id, user_id, role) values ($1, $2, 'admin')`, [OTHER, BOB]);
    await become(BOB);
    expect(await count()).toBe(0);
    expect((await tx.query(`select 1 from public.field_defs where org_id = $1`, [ORG])).rows).toEqual([]);
    expect(await attempt(tx, `delete from public.ticket_field_values where ticket_id = $1`, [id])).toBe("ok");
    const { id: theirs } = await one<{ id: string }>(tx, `insert into public.field_defs (org_id, key, label, type) values ($1, 'site', 'Site', 'text') returning id`, [OTHER]);
    await become(KARIM);
    expect(await count()).toBe(2); // Bob's delete touched nothing
    expect(await attempt(tx, `select public.set_ticket_fields($1, $2)`, [id, JSON.stringify({ [theirs]: "x" })])).toMatch(/does not apply/);
  }));

  it("locks a used field's type, and refuses deleting it (deactivate instead)", () => asMany(async (tx, become) => {
    await become(LEILA);
    const f = await defs(tx);
    await become(ALICE);
    await create(tx, { [f.site]: "paris" });
    await become(LEILA);
    expect(await attempt(tx, `update public.field_defs set type = 'text' where id = $1`, [f.site])).toMatch(/locked/);
    expect(await attempt(tx, `delete from public.field_defs where id = $1`, [f.site])).toMatch(/foreign key/);
    expect(await attempt(tx, `delete from public.field_defs where id = $1`, [f.qty])).toBe("ok");
    await tx.exec("reset role"); // the audit log is admin-only
    const row = await one<{ n: number }>(tx, `select count(*)::int n from public.audit_log where entity = 'field_defs'`);
    expect(row.n).toBeGreaterThan(0);
  }));

  it("audits every value change and writes a history line after the ticket's creation", () => asMany(async (tx, become) => {
    await become(LEILA);
    const f = await defs(tx);
    await tx.query(`update public.field_defs set required = false where id = $1`, [f.site]);
    const ticket = (await one<{ id: string }>(tx, `select id from public.tickets where org_id = $1 and requester_id = $2 limit 1`, [ORG, ALICE])).id;
    await become(KARIM);
    const set = (v: Record<string, unknown>) => tx.query(`select public.set_ticket_fields($1, $2)`, [ticket, JSON.stringify(v)]);
    await set({ [f.site]: "paris", [f.who]: ALICE });
    await set({ [f.site]: "lyon" });
    await set({ [f.site]: "lyon" }); // unchanged: nothing logged
    await set({ [f.who]: null });
    const ev = (await tx.query<{ actor_id: string; to_value: string }>(`select actor_id, to_value from public.ticket_events where ticket_id = $1 and type = 'field' order by id`, [ticket])).rows;
    expect(ev.map((e) => e.actor_id)).toEqual([KARIM, KARIM, KARIM, KARIM]);
    const parsed = ev.map((e) => JSON.parse(e.to_value) as { label: string; from: string | null; to: string | null; to_fr: string | null });
    const lines = parsed.map(({ label, from, to }) => [label, from, to]);
    expect(lines.slice(0, 2)).toEqual(expect.arrayContaining([["site", null, "Paris"], ["for_whom", null, "Alice Martin"]]));
    expect(lines.slice(2)).toEqual([["site", "Paris", "Lyon"], ["for_whom", "Alice Martin", null]]);
    expect(parsed.find((p) => p.label === "site")!.to_fr).toBe("Paris");
    await become(ALICE); // the requester reads her ticket's history
    expect((await one<{ n: number }>(tx, `select count(*)::int n from public.ticket_events where ticket_id = $1 and type = 'field'`, [ticket])).n).toBe(4);
    await tx.exec("reset role");
    const audit = (await tx.query<{ action: string; after: { value: unknown } | null }>(`select action, after from public.audit_log where entity = 'ticket_field_values' and entity_id like $1 || '%' order by id`, [ticket])).rows;
    expect(audit.map((a) => a.action)).toEqual(["insert", "insert", "update", "delete"]);
    expect(audit[2]!.after!.value).toBe("lyon");
  }));

  it("keeps values given with a new request out of its history (they are part of opening it)", () => asMany(async (tx, become) => {
    await become(LEILA);
    const f = await defs(tx);
    await become(ALICE);
    const { id } = await create(tx, { [f.site]: "paris" });
    expect((await tx.query(`select 1 from public.ticket_events where ticket_id = $1 and type = 'field'`, [id])).rows).toEqual([]);
  }));

  it("is not open to anonymous visitors", async () => {
    const r = await db.query<{ anon: boolean }>(`select has_function_privilege('anon', 'public.set_ticket_fields(uuid, jsonb)', 'execute') anon`);
    expect(r.rows[0]!.anon).toBe(false);
  });
});
