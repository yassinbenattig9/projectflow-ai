/** Self-serve signup: create_workspace (templates, limits, isolation). Harness: src/test/db.ts. */
import type { Transaction } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { KARIM, ORG, asMany, asRole, bootDb, fails, one } from "./test/db";

beforeAll(bootDb, 120_000);

const NEW = "10000000-0000-4000-a000-0000000000c1";

/** A fresh auth user (profile made by the auth trigger), then act as them. */
async function newcomer(tx: Transaction, become: (uid: string) => Promise<void>, uid = NEW) {
  await tx.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, '{"full_name": "Nora New"}')`, [uid, `${uid.slice(-4)}@new.test`]);
  await become(uid);
}
const create = (tx: Transaction, name: string, template = "it", zone = "Europe/Paris", lang = "en") =>
  one<{ id: string }>(tx, `select public.create_workspace($1, $2, $3, $4) id`, [name, zone, template, lang]).then((r) => r.id);

describe("create_workspace", () => {
  it("makes the creator admin and seeds the template inside the new org only", async () => {
    const r = await asMany(async (tx, become) => {
      await newcomer(tx, become);
      const org = await create(tx, "  Acme IT ");
      return one(tx, `select o.name, o.slug, o.timezone, o.work_start::text, o.default_lang, o.created_by,
          (select role::text from public.memberships where org_id = o.id and user_id = $2) role,
          (select count(*)::int from public.memberships where org_id = o.id) members,
          (select count(*)::int from public.applications where org_id = o.id) apps,
          (select count(*)::int from public.intervention_types where org_id = o.id) types,
          (select count(*)::int from public.intervention_types t join public.applications a on a.id = t.application_id where t.org_id = o.id and a.org_id = o.id) linked,
          (select count(*)::int from public.sla_policies where org_id = o.id) sla,
          (select count(*)::int from public.kb_categories where org_id = o.id) kb,
          (select count(*)::int from public.automation_rules where org_id = o.id and enabled and created_by = $2) rules,
          current_setting('pf.system', true) sys
        from public.organizations o where o.id = $1`, [org, NEW]);
    });
    expect(r).toEqual({ name: "Acme IT", slug: "acme-it", timezone: "Europe/Paris", work_start: "08:00:00", default_lang: "en", created_by: NEW,
      role: "admin", members: 1, apps: 6, types: 17, linked: 17, sla: 4, kb: 5, rules: 2, sys: "" });
  });

  it("names everything in the workspace language and stores it", async () => {
    const r = await asMany(async (tx, become) => {
      await newcomer(tx, become);
      const org = await create(tx, "Équipe RH", "hr", "Europe/Paris", "fr");
      return one(tx, `select o.slug, o.default_lang,
          (select array_agg(name order by name) from public.applications where org_id = o.id) apps,
          (select array_agg(name order by position) from public.kb_categories where org_id = o.id) kb,
          (select array_agg(name order by name) from public.automation_rules where org_id = o.id) rules
        from public.organizations o where o.id = $1`, [org]);
    });
    expect(r).toEqual({ slug: "equipe-rh", default_lang: "fr",
      apps: ["Arrivées et départs", "Avantages et notes de frais", "Congés et absences", "Dossier salarié", "Formation", "Paie"],
      kb: ["Paie", "Congés et absences", "Avantages", "Règlements", "Managers"],
      rules: ["Alerter avant le dépassement du SLA", "Prévenir les managers des tickets critiques"] });
  });

  it("seeds every template with a sound catalogue", async () => {
    const r = await asMany(async (tx, become) => {
      await newcomer(tx, become);
      const out: Record<string, unknown> = {};
      for (const tpl of ["it", "hr", "facilities", "services", "generic"]) {
        // each template in both languages: forget the last one as the superuser (the per-person limit is tested below)
        for (const lang of ["en", "fr"]) {
          await tx.exec("reset role");
          await tx.query(`update public.organizations set created_by = null where created_by = $1`, [NEW]);
          await become(NEW);
          const org = await create(tx, `Test ${tpl}`, tpl, "UTC", lang);
          out[`${tpl}-${lang}`] = await one(tx, `select (select count(*)::int from public.applications where org_id = $1) > 0 apps,
            (select count(*)::int from public.intervention_types where org_id = $1 and application_id is not null) > 0 types,
            (select count(*)::int from public.sla_policies where org_id = $1) sla`, [org]);
        }
      }
      return out;
    });
    for (const k of ["it", "hr", "facilities", "services", "generic"].flatMap((x) => [`${x}-en`, `${x}-fr`])) {
      expect(r[k], k).toEqual({ apps: true, types: true, sla: 4 });
    }
  });

  it("lets the creator take a ticket when no agent exists yet", async () => {
    const r = await asMany(async (tx, become) => {
      await newcomer(tx, become);
      const org = await create(tx, "Solo desk", "generic");
      const { id } = await one<{ id: string }>(tx, `insert into public.tickets (org_id, requester_id, title, description)
        values ($1, $2, 'Printer is offline', 'Since this morning') returning id`, [org, NEW]);
      const before = await one<{ status: string }>(tx, `select status from public.tickets where id = $1`, [id]);
      await tx.query(`update public.tickets set assignee_id = $2 where id = $1`, [id, NEW]);
      const after = await one<{ status: string; assignee_id: string }>(tx, `select status, assignee_id from public.tickets where id = $1`, [id]);
      return { before: before.status, after };
    });
    expect(r.before).toBe("queued"); // routing only picks agents
    expect(r.after).toEqual({ status: "assigned", assignee_id: NEW });
  });

  it("keeps the new workspace and the existing ones apart", async () => {
    const r = await asMany(async (tx, become) => {
      await newcomer(tx, become);
      const org = await create(tx, "Solo Studio", "services");
      const mine = await one(tx, `select (select count(*)::int from public.tickets where org_id = $1) tickets,
        (select count(*)::int from public.organizations) orgs, (select count(*)::int from public.applications) apps`, [ORG]);
      await become(KARIM);
      const theirs = await one(tx, `select (select count(*)::int from public.organizations where id = $1) org,
        (select count(*)::int from public.applications where org_id = $1) apps,
        (select count(*)::int from public.kb_categories where org_id = $1) kb,
        (select count(*)::int from public.automation_rules where org_id = $1) rules`, [org]);
      return { mine, theirs };
    });
    expect(r.mine).toEqual({ tickets: 0, orgs: 1, apps: 6 });
    expect(r.theirs).toEqual({ org: 0, apps: 0, kb: 0, rules: 0 });
  });

  it("allows one new workspace a day and three in total", async () => {
    await asMany(async (tx, become) => {
      await newcomer(tx, become);
      await create(tx, "First");
      await fails(create(tx, "Second"), /less than a day ago/);
    });
    await asMany(async (tx, become) => {
      await tx.query(`insert into auth.users (id, email) values ($1, 'old@new.test')`, [NEW]);
      for (const n of [1, 2, 3]) {
        await tx.query(`insert into public.organizations (name, slug, created_by, created_at) values ($1, $1, $2, now() - interval '3 days')`, [`old-${n}`, NEW]);
      }
      await become(NEW);
      await fails(create(tx, "Fourth"), /limit of 3 workspaces/);
    });
  });

  it("adds a suffix when the slug is taken", async () => {
    const slug = await asMany(async (tx, become) => {
      await tx.query(`insert into public.organizations (name, slug) values ('Acme', 'acme')`);
      await newcomer(tx, become);
      const org = await create(tx, "ACME!", "generic");
      return (await one<{ slug: string }>(tx, `select slug from public.organizations where id = $1`, [org])).slug;
    });
    expect(slug).toMatch(/^acme-[0-9a-f]{6}$/);
  });

  it("refuses bad input", async () => {
    await asMany(async (tx, become) => {
      await newcomer(tx, become);
      await tx.exec("savepoint s");
      await fails(create(tx, "X"), /2 to 80 characters/);
      await tx.exec("rollback to savepoint s");
      await fails(create(tx, "🚀 !!"), /at least 2 letters or digits/);
      await tx.exec("rollback to savepoint s");
      await fails(create(tx, "Fine name", "agency"), /unknown workspace template/);
      await tx.exec("rollback to savepoint s");
      await fails(create(tx, "Fine name", "it", "Mars/Olympus"), /unknown time zone/);
    });
  });

  it("is closed to anonymous visitors", async () => {
    await asRole("anon", null, async (tx) => {
      await fails(tx.query(`select public.create_workspace('Nope', 'UTC', 'it')`), /permission denied/);
    });
  });
});
