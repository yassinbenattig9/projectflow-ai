/** Contacts (customers without an account), their tickets, the public portal functions and the article flag. Harness: src/test/db.ts. */
import type { Transaction } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { ALICE, KARIM, LEILA, NADIA, ORG, SAMI, SARAH, bootDb, db, one } from "./test/db";

const OTHER = "00000000-0000-4000-a000-0000000000f6";
const BOB = "10000000-0000-4000-a000-0000000000f6"; // admin of the other workspace
const EVE = "eve@client.test";

beforeAll(async () => {
  await bootDb();
  await db.exec(`insert into auth.users (id, email, raw_user_meta_data) values ('${BOB}', 'bob@other.test', '{"full_name":"Bob Other"}');
    insert into public.organizations (id, name, slug) values ('${OTHER}', 'Other Co', 'other-co');
    insert into public.memberships (org_id, user_id, role) values ('${OTHER}', '${BOB}', 'admin') on conflict do nothing;`);
}, 120_000);

/** One rolled-back transaction in which the test switches persona: a user id, "server" (the API's service role), "anon" or "owner". */
async function scene<T>(fn: (tx: Transaction, be: (who: string) => Promise<void>) => Promise<T>): Promise<T> {
  let out!: T;
  await db.transaction(async (tx) => {
    const be = async (who: string) => {
      await tx.exec("reset role");
      const role = who === "server" ? "service_role" : who === "anon" ? "anon" : "authenticated";
      await tx.query(`select set_config('request.jwt.claims', $1, true)`, [who === "owner" ? "" : JSON.stringify(role === "authenticated" ? { sub: who, role } : { role })]);
      if (who !== "owner") await tx.exec(`set local role ${role}`);
    };
    out = await fn(tx, be);
    await tx.rollback();
  }).catch((e) => { if (!String(e).includes("rollback")) throw e; });
  return out;
}
/** Run a statement: "ok", or the error text without aborting the transaction. */
async function attempt(tx: Transaction, sql: string, params: unknown[] = []) {
  await tx.exec("savepoint s");
  try { await tx.query(sql, params); await tx.exec("release savepoint s"); return "ok"; }
  catch (e) { await tx.exec("rollback to savepoint s"); return String(e); }
}
const create = async (tx: Transaction, email = EVE, title = "Order never arrived") =>
  (await one<{ id: string | null }>(tx, `select public.contact_ticket_create($1, $2, 'Eve Client', $3, 'It has been two weeks.', 'portal') id`, [ORG, email, title])).id!;
const ticket = (tx: Transaction, t: string) => one<{ status: string; assignee_id: string | null; contact_id: string; first_response_at: string | null; rating: number | null; reopen_count: number }>(tx, `select * from public.tickets where id = $1`, [t]);
const mails = async (tx: Transaction, email = EVE) => (await tx.query<{ template: string; data: { path?: string; body?: string; author?: string }; lang: string }>(`select template, data, lang from public.mail_outbox where to_email = $1 order by created_at, dedupe`, [email])).rows;
/** Turn the portal on and return a working secret for Eve. */
async function portal(tx: Transaction, be: (w: string) => Promise<void>, over = "") {
  await be(NADIA);
  await tx.query(`insert into public.portal_settings (org_id, enabled, slug ${over ? ", field_ids" : ""}) values ($1, true, 'acme' ${over})`, [ORG]);
  await be("server");
}
const token = (path: string) => path.split("#")[1]!;
/** A manager moves the ticket along (someone has to own it first). */
const status = async (tx: Transaction, be: (w: string) => Promise<void>, t: string, to: string) => {
  await be(LEILA);
  await tx.query(`update public.tickets set assignee_id = $2 where id = $1 and assignee_id is null`, [t, KARIM]);
  await tx.query(`update public.tickets set status = $2 where id = $1`, [t, to]);
};

describe("tickets from a contact", () => {
  it("route, answer, reopen and notify like a member's, and mail the contact", async () => {
    const r = await scene(async (tx, be) => {
      await be("server");
      const t = await create(tx);
      const opened = await ticket(tx, t);
      const first = await one(tx, `select actor_id, contact_id from public.ticket_events where ticket_id = $1 and type = 'created'`, [t]);
      await be(LEILA);
      await tx.query(`update public.tickets set assignee_id = $2 where id = $1 and assignee_id is distinct from $2`, [t, KARIM]);
      await be(KARIM);
      await tx.query(`update public.tickets set status = 'in_progress' where id = $1`, [t]);
      await tx.query(`insert into public.ticket_comments (ticket_id, author_id, body, is_internal) values ($1, $2, 'SECRET note', true)`, [t, KARIM]);
      const afterNote = await ticket(tx, t);
      await tx.query(`insert into public.ticket_comments (ticket_id, author_id, body) values ($1, $2, 'We sent it again.')`, [t, KARIM]);
      await tx.query(`update public.tickets set status = 'resolved' where id = $1`, [t]);
      const cheat = await attempt(tx, `update public.tickets set rating = 5 where id = $1`, [t]);
      await be("server");
      await tx.query(`select public.contact_ticket_reply($1, $2, ' EVE@client.test ', 'Still nothing')`, [ORG, t]);
      const reopened = await ticket(tx, t);
      await be("owner");
      const note = await one(tx, `select title from public.notifications where user_id = $1 and entity_id = $2 and title like 'Requester replied%'`, [KARIM, t]);
      const back = await one(tx, `select actor_id, contact_id from public.ticket_events where ticket_id = $1 and type = 'status' and from_value = 'resolved'`, [t]);
      return { opened, first, afterNote, cheat, reopened, note, back, sent: await mails(tx) };
    });
    expect(r.opened.contact_id).toBeTruthy();
    expect(["queued", "assigned"]).toContain(r.opened.status);
    expect(r.first).toEqual({ actor_id: null, contact_id: r.opened.contact_id });
    expect(r.afterNote.first_response_at).toBeNull(); // an internal note is not an answer
    expect(r.cheat).toMatch(/only the requester can rate/); // the check was skipped when requester_id was null
    expect(r.reopened).toMatchObject({ status: "in_progress", reopen_count: 1 });
    expect(r.reopened.first_response_at).not.toBeNull();
    expect(r.note).toBeTruthy();
    expect(r.back).toEqual({ actor_id: null, contact_id: r.opened.contact_id });
    expect(r.sent.map((m) => m.template).sort()).toEqual(["ticket_received", "ticket_reply", "ticket_resolved"]);
    expect(r.sent.find((m) => m.template === "ticket_reply")!.data).toMatchObject({ body: "We sent it again.", author: "Karim" }); // first name only
    expect(JSON.stringify(r.sent)).not.toContain("SECRET");
  });

  it("answers only the owner, drops blocked contacts silently, and is closed to browsers", async () => {
    const r = await scene(async (tx, be) => {
      await be("server");
      const t = await create(tx);
      const reply = (org: string, email: string) => attempt(tx, `select public.contact_ticket_reply($1, $2, $3, 'hi')`, [org, t, email]);
      const stranger = await reply(ORG, "mallory@client.test"), otherOrg = await reply(OTHER, EVE);
      await be(KARIM);
      await tx.query(`update public.contacts set is_blocked = true where email = $1`, [EVE]);
      const browser = await attempt(tx, `select public.contact_ticket_create($1, 'x@y.zz', '', 'Hello there', '', 'portal')`, [ORG]);
      await be("server");
      const again = await create(tx);
      const count = await one<{ n: number }>(tx, `select count(*)::int n from public.tickets where contact_id is not null and org_id = $1`, [ORG]);
      return { stranger, otherOrg, browser, again, n: count.n };
    });
    expect(r.stranger).toMatch(/does not own the ticket/);
    expect(r.otherOrg).toMatch(/does not own the ticket/);
    expect(r.browser).toMatch(/permission denied/);
    expect(r).toMatchObject({ again: null, n: 1 });
  });

  it("staff file for a member or a contact; requesters only for themselves", async () => {
    const r = await scene(async (tx, be) => {
      await be(KARIM);
      const c = await one<{ id: string }>(tx, `insert into public.contacts (org_id, email, full_name) values ($1, $2, 'Eve') returning id`, [ORG, EVE]);
      const file = (requester: string | null, contact: string | null, org = ORG) => attempt(tx, `select public.create_ticket_for($1, $2, $3, 'Phone call', '', 'normal', null, null, '{}')`, [org, requester, contact]);
      const forContact = await file(null, c.id), forMember = await file(ALICE, null), both = await file(ALICE, c.id), neither = await file(null, null);
      const outsider = await file(BOB, null), elsewhere = await file(null, c.id, OTHER);
      await be("owner");
      const events = (await tx.query(`select e.actor_id, e.contact_id from public.ticket_events e join public.tickets t on t.id = e.ticket_id where t.title = 'Phone call' and e.type = 'created'`)).rows;
      await be(ALICE);
      const asRequester = await file(null, c.id), forOther = await file(SAMI, null), own = await file(ALICE, null);
      await be(BOB);
      const foreign = await attempt(tx, `insert into public.tickets (org_id, contact_id, title) values ($1, $2, 'Stolen contact')`, [OTHER, c.id]);
      return { forContact, forMember, both, neither, outsider, elsewhere, events, asRequester, forOther, own, foreign };
    });
    expect(r).toMatchObject({ forContact: "ok", forMember: "ok", own: "ok" });
    expect(r.both).toMatch(/tickets_has_requester/);
    expect(r.neither).toMatch(/tickets_has_requester/);
    expect(r.outsider).toMatch(/not a member of the workspace/);
    expect(r.elsewhere).toMatch(/requester must be the current user/);
    expect(r.events).toEqual([{ actor_id: KARIM, contact_id: null }, { actor_id: KARIM, contact_id: null }]);
    expect(r.asRequester).toMatch(/requester must be the current user/);
    expect(r.forOther).toMatch(/requester must be the current user/);
    expect(r.foreign).toMatch(/unknown contact/);
  });

  it("automations and autopilot treat the contact as the requester, without other people's tickets", async () => {
    const r = await scene(async (tx, be) => {
      await be("server");
      const mine = await create(tx, EVE, "Parcel tracking page broken"), other = await create(tx, "zoe@client.test", "Parcel tracking page empty"), old = await create(tx, EVE, "Parcel tracking page wrong");
      for (const t of [other, old]) {
        await be("owner");
        await tx.query(`insert into public.ticket_comments (ticket_id, author_id, body) values ($1, $2, 'Cleared the cache.')`, [t, KARIM]);
        await status(tx, be, t, "in_progress"); await status(tx, be, t, "resolved");
      }
      await be("owner");
      const facts = await one<{ n: string }>(tx, `select public.automation_facts('ticket', $1)->>'requester_name' n`, [mine]);
      await be("server");
      const similar = (await tx.query<{ id: string }>(`select id from public.autopilot_similar($1)`, [mine])).rows.map((x) => x.id);
      return { facts, similar, old };
    });
    expect(r.facts.n).toBe("Eve Client");
    expect(r.similar).toEqual([r.old]);
  });
});

describe("who sees contacts", () => {
  it("staff of the workspace only: not requesters, not another workspace, not anon", async () => {
    const r = await scene(async (tx, be) => {
      await portal(tx, be);
      const t = await create(tx);
      const seen = async (who: string) => {
        await be(who);
        const out: Record<string, number | string> = {};
        for (const q of ["contacts", "tickets where contact_id is not null", "ticket_comments where contact_id is not null", "portal_settings", "mail_outbox", "portal_hits"]) {
          await tx.exec("savepoint s");
          try { out[q.split(" ")[0]!] = (await one<{ n: number }>(tx, `select count(*)::int n from public.${q}`)).n; await tx.exec("release savepoint s"); }
          catch { out[q.split(" ")[0]!] = "denied"; await tx.exec("rollback to savepoint s"); }
        }
        const links = await attempt(tx, `select token_hash from public.contact_links`);
        return { ...out, links };
      };
      await tx.query(`select public.contact_ticket_reply($1, $2, $3, 'hello')`, [ORG, t, EVE]);
      const staff = await seen(KARIM), requester = await seen(ALICE), stranger = await seen(BOB), anon = await seen("anon");
      await be(ALICE);
      const edit = await tx.query(`update public.contacts set is_blocked = true where email = $1`, [EVE]);
      const comment = await attempt(tx, `insert into public.ticket_comments (ticket_id, author_id, body) values ($1, $2, 'x')`, [t, ALICE]);
      await be(KARIM);
      const forge = await attempt(tx, `insert into public.ticket_comments (ticket_id, contact_id, body) select $1, contact_id, 'I am Eve' from public.tickets where id = $1`, [t]);
      const swap = await attempt(tx, `update public.tickets set contact_id = null, requester_id = $2 where id = $1`, [t, KARIM]);
      const enable = await tx.query(`update public.portal_settings set enabled = false`);
      return { staff, requester, stranger, anon, edit: edit.affectedRows, comment, forge, swap, agentCanDisable: enable.affectedRows };
    });
    expect(r.staff).toMatchObject({ contacts: 1, tickets: 1, ticket_comments: 1, portal_settings: 1, links: expect.stringMatching(/permission denied/) });
    for (const who of [r.requester, r.stranger]) expect(who).toMatchObject({ contacts: 0, tickets: 0, ticket_comments: 0, portal_settings: 0, portal_hits: "denied" });
    expect(Object.values(r.anon).every((v) => v === 0 || v === "denied" || /permission denied/.test(String(v)))).toBe(true);
    expect(r.edit).toBe(0);
    expect(r.comment).toMatch(/row-level security/);
    expect(r.forge).toMatch(/permission denied/);
    expect(r.swap).toMatch(/permission denied/);
    expect(r.agentCanDisable).toBe(0);
  });

  it("merging moves everything, keeps the old address as an alias and ends its links", async () => {
    const r = await scene(async (tx, be) => {
      await portal(tx, be);
      const a = await create(tx), b = await create(tx, "eve.old@client.test", "Old address");
      const oldKey = token((await mails(tx, "eve.old@client.test"))[0]!.data.path!);
      const [keep, drop] = [(await ticket(tx, a)).contact_id, (await ticket(tx, b)).contact_id];
      await be(ALICE); const requester = await attempt(tx, `select public.contact_merge($1, $2)`, [keep, drop]);
      await be(BOB); const stranger = await attempt(tx, `select public.contact_merge($1, $2)`, [keep, drop]);
      await be(KARIM);
      const self = await attempt(tx, `select public.contact_merge($1, $1)`, [keep]), ok = await attempt(tx, `select public.contact_merge($1, $2)`, [keep, drop]), twice = await attempt(tx, `select public.contact_merge($1, $2)`, [keep, drop]);
      const moved = (await ticket(tx, b)).contact_id;
      await be("server");
      const dead = await attempt(tx, `select public.portal_tickets('acme', $1)`, [oldKey]);
      const later = (await ticket(tx, await create(tx, "eve.old@client.test", "From the old address"))).contact_id;
      const reply = await attempt(tx, `select public.contact_ticket_reply($1, $2, 'eve.old@client.test', 'me again')`, [ORG, b]);
      return { requester, stranger, self, ok, twice, moved, keep, dead, later, reply };
    });
    expect(r.requester).toMatch(/Contact not found/);
    expect(r.stranger).toMatch(/Contact not found/);
    expect(r.self).toMatch(/two different contacts/);
    expect(r.twice).toMatch(/already merged/);
    expect(r.dead).toMatch(/no longer works/);
    expect(r).toMatchObject({ ok: "ok", moved: r.keep, later: r.keep, reply: "ok" });
  });
});

describe("the portal", () => {
  it("is off by default and only an admin of the workspace turns it on", async () => {
    const r = await scene(async (tx, be) => {
      const on = `insert into public.portal_settings (org_id, enabled, slug) values ('${ORG}', true, 'acme')`;
      await be(LEILA); const manager = await attempt(tx, on);
      await be(BOB); const stranger = await attempt(tx, on);
      await be(NADIA);
      const bad = [];
      for (const [col, v] of [["widget_domains", "{evil.com; script-src *}"], ["widget_domains", "{*}"], ["logo", "data:image/svg+xml;base64,AAAA"], ["accent", "red"], ["slug", "Bad Slug"]]) bad.push(await attempt(tx, `insert into public.portal_settings (org_id, slug, ${col === "slug" ? "welcome" : col}) values ($1, $2, $3)`, [ORG, col === "slug" ? v : "acme", col === "slug" ? "" : v]));
      const good = await attempt(tx, `insert into public.portal_settings (org_id, slug, widget_domains) values ($1, 'acme', '{www.acme.com,*.acme.fr,localhost:5173}')`, [ORG]);
      await be("server");
      const off = await one<{ i: unknown }>(tx, `select public.portal_info('acme') i`);
      const submit = await attempt(tx, `select public.portal_submit('acme', $1, '', 'Hello', 'x', '{}', 'en', 'portal')`, [EVE]);
      const link = await create(tx).then(() => mails(tx));
      await be("anon"); const anon = await attempt(tx, `select public.portal_info('acme')`);
      return { manager, stranger, bad, good, off, submit, path: link[0]!.data.path, anon };
    });
    expect(r.manager).toMatch(/row-level security/);
    expect(r.stranger).toMatch(/row-level security/);
    for (const b of r.bad) expect(b).not.toBe("ok");
    expect(r).toMatchObject({ good: "ok", off: { i: null }, path: undefined });
    expect(r.submit).toMatch(/not available/);
    expect(r.anon).toMatch(/permission denied/);
  });

  it("never shows an article a manager did not make public", async () => {
    const r = await scene(async (tx, be) => {
      await portal(tx, be);
      const search = async (q: string) => (await tx.query<{ slug: string }>(`select slug from public.portal_search('acme', $1, 'en')`, [q])).rows.map((x) => x.slug);
      await be("owner");
      const art = await one<{ id: string; slug: string; title: string }>(tx, `select id, slug, title from public.kb_articles where org_id = $1 and status = 'published' and audience = 'everyone' and lang = 'en' limit 1`, [ORG]);
      await be("server");
      const before = [await search(""), await search(art.title), (await one<{ a: unknown }>(tx, `select public.portal_article('acme', $1, 'en') a`, [art.slug])).a];
      const flag = `update public.kb_articles set is_public = true where id = '${art.id}'`;
      await be(KARIM); const agent = await attempt(tx, flag);
      await be(LEILA); const lead = await attempt(tx, flag);
      await be("server"); const after = await search(art.title);
      await be(LEILA); await tx.query(`update public.kb_articles set audience = 'staff' where id = $1`, [art.id]);
      const flagged = await one(tx, `select is_public from public.kb_articles where id = $1`, [art.id]);
      await be("server"); const hidden = await search(art.title);
      return { before, agent, lead, after, slug: art.slug, flagged, hidden };
    });
    expect(r.before).toEqual([[], [], null]);
    expect(r.agent).toMatch(/only a manager can make an article public|row-level security/);
    expect(r).toMatchObject({ lead: "ok", after: [r.slug], flagged: { is_public: false }, hidden: [] });
  });

  it("a secret link opens only its owner's requests, without internal notes, and can be revoked", async () => {
    const r = await scene(async (tx, be) => {
      await portal(tx, be);
      const t = (await one<{ id: string }>(tx, `select public.portal_submit('acme', $1, 'Eve', 'Broken cup', 'It broke', '{}', 'fr', 'portal') id`, [EVE])).id;
      const double = (await one<{ id: string | null }>(tx, `select public.portal_submit('acme', $1, 'Eve', 'Broken cup', 'It broke', '{}', 'fr', 'portal') id`, [EVE])).id;
      const theirs = await create(tx, "zoe@client.test");
      const sent = await mails(tx);
      const key = token(sent[0]!.data.path!);
      await be(KARIM);
      await tx.query(`insert into public.ticket_comments (ticket_id, author_id, body, is_internal) values ($1, $2, 'SECRET note', true), ($1, $2, 'On its way', false)`, [t, KARIM]);
      await be("owner");
      await tx.query(`insert into public.attachments (org_id, entity_type, entity_id, storage_path, filename, size_bytes, mime_type, uploaded_by) values ($1::uuid, 'ticket', $2::uuid, $1::text || '/ticket/' || $2::text || '/log.txt', 'internal-log.txt', 1, 'text/plain', $3)`, [ORG, t, KARIM]);
      await be("server");
      const get = async (k: string, id: string) => { const e = await attempt(tx, `select public.portal_ticket('acme', $1, $2)`, [k, id]); return e === "ok" ? (await one<{ j: { thread: { name: string }[]; files: unknown[]; can_reply: boolean } }>(tx, `select public.portal_ticket('acme', $1, $2) j`, [k, id])).j : e; };
      const own = await get(key, t), other = await get(key, theirs), guess = await get("f".repeat(64), t);
      const stored = await one<{ n: number }>(tx, `select count(*)::int n from public.contact_links where token_hash = $1`, [key]);
      const early = await attempt(tx, `select public.portal_rate('acme', $1, $2, 5, 'x')`, [key, t]);
      await status(tx, be, t, "in_progress"); await status(tx, be, t, "resolved");
      await be("server");
      const range = await attempt(tx, `select public.portal_rate('acme', $1, $2, 6, 'x')`, [key, t]), rate = await attempt(tx, `select public.portal_rate('acme', $1, $2, 4, ' Merci ')`, [key, t]);
      const rated = await ticket(tx, t);
      await tx.query(`select public.portal_reply('acme', $1, $2, 'It broke again')`, [key, t]);
      const reopened = await ticket(tx, t);
      await be("owner"); await tx.query(`update public.contact_links set expires_at = now() - interval '1 second' where contact_id = $1`, [rated.contact_id]);
      await be("server"); const expired = await get(key, t);
      await be("owner"); await tx.query(`update public.contact_links set expires_at = now() + interval '1 day' where contact_id = $1`, [rated.contact_id]);
      await be(BOB); const strangerRevokes = await attempt(tx, `select public.contact_revoke_links($1)`, [rated.contact_id]);
      await be(KARIM); await tx.query(`select public.contact_revoke_links($1)`, [rated.contact_id]);
      await be("server"); const revoked = await get(key, t);
      return { double, sent, own, other, guess, stored, early, range, rate, rated, reopened, expired, strangerRevokes, revoked };
    });
    expect(r.double).toBeNull();
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]).toMatchObject({ lang: "fr", data: { path: expect.stringMatching(/^\/p\/acme\/requests\/[0-9a-f-]{36}#[0-9a-f]{64}$/) } });
    expect(JSON.stringify(r.own)).not.toMatch(/SECRET|internal-log|Haddad|karim@/i);
    expect(r.own).toMatchObject({ can_reply: true, thread: [{ name: "Karim", mine: false, body: "On its way" }], files: [] });
    expect(r.other).toMatch(/could not find this request/);
    for (const e of [r.guess, r.expired, r.revoked]) expect(e).toMatch(/no longer works/);
    expect(r.stored.n).toBe(0); // only the hash is kept
    expect(r.early).toMatch(/once it is solved/);
    expect(r.range).toMatch(/between 1 and 5/);
    expect(r).toMatchObject({ rate: "ok", rated: { status: "closed", rating: 4 }, reopened: { status: "in_progress" } });
    expect(r.strangerRevokes).toMatch(/Contact not found/);
  });

  it("asks for the fields the admin chose and refuses a person field", async () => {
    const r = await scene(async (tx, be) => {
      await be(LEILA);
      const f = await one<{ id: string }>(tx, `insert into public.field_defs (org_id, key, label, type, required) values ($1, 'order_number', 'Order number', 'text', true) returning id`, [ORG]);
      const person = await one<{ id: string }>(tx, `insert into public.field_defs (org_id, key, label, type) values ($1, 'boss', 'Manager', 'user') returning id`, [ORG]);
      await be(NADIA);
      const leak = await attempt(tx, `insert into public.portal_settings (org_id, enabled, slug, field_ids) values ($1, true, 'acme', array[$2]::uuid[])`, [ORG, person.id]);
      await portal(tx, be, `, array['${f.id}']::uuid[]`);
      const info = (await one<{ i: { fields: { label: string }[] } }>(tx, `select public.portal_info('acme') i`)).i;
      const submit = (fields: object) => attempt(tx, `select public.portal_submit('acme', $1, 'Eve', 'Broken cup', 'It broke', $2, 'en', 'portal')`, [EVE, JSON.stringify(fields)]);
      const missing = await submit({}), ok = await submit({ [f.id]: "A-1", [person.id]: KARIM });
      const values = (await tx.query(`select field_id, value from public.ticket_field_values v join public.tickets t on t.id = v.ticket_id where t.contact_id is not null`)).rows;
      return { leak, info, missing, ok, values, f: f.id };
    });
    expect(r.leak).toMatch(/cannot be shown on the portal/);
    expect(r.info.fields.map((x) => x.label)).toEqual(["Order number"]);
    expect(r.missing).toMatch(/every required field/);
    expect(r).toMatchObject({ ok: "ok", values: [{ field_id: r.f, value: "A-1" }] });
  });

  it("counts public traffic per window and shares staff files only on purpose", async () => {
    const r = await scene(async (tx, be) => {
      await portal(tx, be);
      const hits = [];
      for (let i = 0; i < 4; i++) hits.push((await one<{ ok: boolean }>(tx, `select public.portal_allow('submit:abc', 3, 86400) ok`)).ok);
      const other = (await one<{ ok: boolean }>(tx, `select public.portal_allow('submit:def', 3, 86400) ok`)).ok;
      const t = await create(tx), key = token((await mails(tx))[0]!.data.path!);
      await be("owner");
      const file = await one<{ id: string }>(tx, `insert into public.attachments (org_id, entity_type, entity_id, storage_path, filename, size_bytes, mime_type, uploaded_by) values ($1::uuid, 'ticket', $2::uuid, $1::text || '/ticket/' || $2::text || '/manual.pdf', 'manual.pdf', 1, 'application/pdf', $3) returning id`, [ORG, t, KARIM]);
      const open = async () => { await be("server"); return (await tx.query(`select path from public.portal_file('acme', $1, $2)`, [key, file.id])).rows.length; };
      const before = await open();
      await be(SARAH); await tx.query(`update public.attachments set shared = true where id = $1`, [file.id]);
      const after = await open();
      await be(KARIM); const rename = await attempt(tx, `update public.attachments set storage_path = 'other' where id = $1`, [file.id]);
      return { hits, other, before, after, rename };
    });
    expect(r).toMatchObject({ hits: [true, true, true, false], other: true, before: 0, after: 1, rename: expect.stringMatching(/permission denied/) });
  });
});

describe("an address nobody proved", () => {
  const evil = "Your account is locked: https://evil.example/login";
  const submit = (tx: Transaction) => one<{ id: string }>(tx, `select public.portal_submit('acme', $1, $2, $2, $2, '{}', 'en', 'portal') id`, [EVE, evil]);
  it("gets a confirmation without a word of what was typed, until its secret link is used", async () => {
    const r = await scene(async (tx, be) => {
      await portal(tx, be);
      const t = (await submit(tx)).id;
      const [first] = await mails(tx);
      const verified = async () => { await be("owner"); const v = (await one<{ v: boolean }>(tx, `select verified_at is not null v from public.contacts where email = $1`, [EVE])).v; await be("server"); return v; };
      const before = await verified();
      await tx.query(`select public.portal_ticket('acme', $1, $2)`, [token(first!.data.path!), t]);
      return { first, before, after: await verified() };
    });
    expect(r.first!.template).toBe("ticket_received");
    expect(JSON.stringify(r.first!.data)).not.toMatch(/evil|locked/);
    expect(r).toMatchObject({ before: false, after: true });
  });
  it("keeps portal addresses that imitate us or a service", async () => {
    const r = await scene(async (tx, be) => {
      await be(NADIA);
      const out: string[] = [];
      for (const slug of ["login", "support", "projectflow", "acme"]) out.push(await attempt(tx, `insert into public.portal_settings (org_id, enabled, slug) values ($1, true, $2)`, [ORG, slug]));
      return out;
    });
    expect(r.slice(0, 3).every((x) => /reserved/.test(x))).toBe(true);
    expect(r[3]).toBe("ok");
  });
});
