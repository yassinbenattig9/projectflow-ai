import type { Transaction } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { ALICE, KARIM, NADIA, ORG, SAMI, as, asMany, bootDb, db } from "./test/db";

interface Row { kind: string; id: string; title: string; number: number | null; status: string | null; person: string | null; place: string | null; snippet: string | null; parent: string | null; parent_id: string | null }
const search = async (tx: Transaction, q: string, org = ORG) => (await tx.query<Row>("select * from public.search_all($1, $2, 'en')", [org, q])).rows;
const B = "00000000-0000-4000-a000-0000000000b1", OUTSIDER = "10000000-0000-4000-a000-0000000000b1";
const T = "50000000-0000-4000-a000-0000000000", tid = (n: number) => `${T}${String(n).padStart(2, "0")}`;

beforeAll(async () => {
  await bootDb();
  await db.exec(`
    insert into auth.users (id, email, raw_user_meta_data) values ('${OUTSIDER}', 'out@b.test', '{"full_name":"Out Sider"}');
    insert into public.organizations (id, name, slug) values ('${B}', 'Other', 'other-b');
    insert into public.memberships (org_id, user_id, role) values ('${B}', '${OUTSIDER}', 'admin');
    set session_replication_role = replica;
    insert into public.contacts (id, org_id, email, full_name, company) values ('${tid(90)}', '${ORG}', 'zoe@quokka.example', 'Zoé Quokkason', 'Quokka SA');
    insert into public.tickets (id, org_id, number, title, description, requester_id, contact_id, status, created_at) values
      ('${tid(1)}', '${ORG}', 9001, 'Quokka old and open', 'x', '${ALICE}', null, 'assigned', now() - interval '9 days'),
      ('${tid(2)}', '${ORG}', 9002, 'Quokka new but closed', 'x', '${ALICE}', null, 'closed', now()),
      ('${tid(3)}', '${ORG}', 9003, 'Quokka newest open', 'x', '${SAMI}', null, 'queued', now() - interval '1 day'),
      ('${tid(4)}', '${ORG}', 9004, 'Réunion impossible à réserver', 'The CAFÉTÉRIA screen says "wombat-err 17"', '${ALICE}', null, 'new', now()),
      ('${tid(5)}', '${ORG}', 9005, 'From a customer', 'x', null, '${tid(90)}', 'new', now()),
      ('${tid(6)}', '${B}', 1, 'Quokka of the other workspace', 'x', '${OUTSIDER}', null, 'new', now());
    insert into public.ticket_comments (ticket_id, author_id, body, is_internal) values
      ('${tid(1)}', '${KARIM}', 'Please restart the narwhal service', false),
      ('${tid(1)}', '${KARIM}', 'Probably an axolotl problem, do not tell her', true),
      ('${tid(6)}', '${OUTSIDER}', 'narwhal axolotl', false);
    insert into public.tasks (id, org_id, title, created_by) values ('${tid(20)}', '${ORG}', 'Feed the quokka', '${KARIM}');
    insert into public.attachments (id, org_id, entity_type, entity_id, storage_path, filename, size_bytes, mime_type, uploaded_by) values
      ('${tid(30)}', '${ORG}', 'ticket', '${tid(1)}', '${ORG}/ticket/${tid(1)}/a', E'quokka_re\\u0301sume\\u0301.v2.pdf', 1, 'application/pdf', '${KARIM}'),
      ('${tid(31)}', '${ORG}', 'ticket', '${tid(3)}', '${ORG}/ticket/${tid(3)}/a', 'quokka-secret.pdf', 1, 'application/pdf', '${KARIM}');
    set session_replication_role = origin;`);
}, 120_000);

const tickets = (rows: Row[]) => rows.filter((r) => r.kind === "ticket").map((r) => r.number);

describe("search_all", () => {
  it("lists open tickets first, then the newest, and other kinds after", () => as(KARIM, async (tx) => {
    const r = await search(tx, "quokka");
    expect(tickets(r)).toEqual([9005, 9003, 9001, 9002]); // 9005: asked by a customer of that name
    expect(r[2]).toMatchObject({ status: "assigned", person: "Alice Martin", place: null });
    expect(new Set(r.map((x) => x.kind))).toEqual(new Set(["ticket", "task", "contact", "file"]));
  }));
  it("puts a ticket number first, in every way people write it", () => as(KARIM, async (tx) => {
    for (const q of ["9002", "TCK-9002", "tck9002", "#9002"]) expect(tickets(await search(tx, q))[0]).toBe(9002);
  }));
  it("ignores accents, case and punctuation, and finds unfinished words", () => as(KARIM, async (tx) => {
    for (const q of ["reunion", "RÉUNION reserv", "cafeteria wombat err 17", "the reunion"]) expect(tickets(await search(tx, q))).toEqual([9004]);
    expect((await search(tx, "resume")).map((r) => r.id)).toContain(tid(30)); // decomposed accents, as a Mac names files
  }));
  it("forgives typing mistakes in names", () => as(KARIM, async (tx) => {
    expect(tickets(await search(tx, "quoka"))).toContain(9003);
    expect(tickets(await search(tx, "reuinon"))).toContain(9004);
    expect((await search(tx, "Quokasson")).map((r) => r.kind)).toContain("contact");
    expect(await search(tx, "zzyzxq")).toEqual([]);
  }));
  it("says where the words are", () => as(KARIM, async (tx) => {
    expect((await search(tx, "wombat"))[0]).toMatchObject({ place: "description", snippet: expect.stringContaining("wombat-err 17") });
    expect((await search(tx, "narwhal"))[0]).toMatchObject({ number: 9001, place: "message", snippet: expect.stringContaining("narwhal") });
    expect((await search(tx, "axolotl"))[0]).toMatchObject({ number: 9001, place: "note" });
  }));
  it("shows a requester their own tickets, never an internal note, another person's ticket, a customer or a staff file", () => as(ALICE, async (tx) => {
    const r = await search(tx, "quokka");
    expect(tickets(r)).toEqual([9001, 9002]);
    expect(r.filter((x) => x.kind !== "ticket").map((x) => x.id)).toEqual([tid(30)]);
    expect(await search(tx, "axolotl")).toEqual([]);
    expect(tickets(await search(tx, "narwhal"))).toEqual([9001]);
    expect(tickets(await search(tx, "9003"))).toEqual([]);
    expect((await search(tx, "quokasson")).filter((x) => x.kind === "contact")).toEqual([]);
    const ids = await tx.query("select * from public.search_ids($1, 'axolotl')", [ORG]); // the lower function alone tells nothing either
    expect(ids.rows).toEqual([]);
  }));
  it("finds a colleague's ticket while the requester follows it, never its internal notes", () => asMany(async (tx, become) => {
    await become(SAMI);
    expect(tickets(await search(tx, "narwhal"))).toEqual([]);
    await become(KARIM);
    await tx.query("insert into public.ticket_watchers (ticket_id, user_id) values ($1, $2)", [tid(1), SAMI]);
    await become(SAMI);
    expect(tickets(await search(tx, "narwhal"))).toEqual([9001]); // a public message
    expect(tickets(await search(tx, "quokka old"))).toEqual([9001]);
    expect(tickets(await search(tx, "quoka"))).toContain(9001); // the typo path has its own filter
    expect(await search(tx, "axolotl")).toEqual([]);
    expect((await tx.query("select * from public.search_ids($1, 'axolotl')", [ORG])).rows).toEqual([]);
    await tx.query("delete from public.ticket_watchers where ticket_id = $1 and user_id = $2", [tid(1), SAMI]);
    expect(tickets(await search(tx, "narwhal"))).toEqual([]);
    expect(tickets(await search(tx, "quoka"))).not.toContain(9001);
  }));
  it("keeps workspaces apart, both ways", () => asMany(async (tx, become) => {
    await become(OUTSIDER);
    expect((await search(tx, "quokka", B)).map((r) => r.id)).toEqual([tid(6)]);
    for (const q of ["quokka", "narwhal", "quoka", "9001"]) {
      expect(await search(tx, q, ORG)).toEqual([]);
      expect((await tx.query("select * from public.search_ids($1, $2)", [ORG, q])).rows).toEqual([]);
    }
    await become(NADIA);
    expect((await search(tx, "narwhal")).map((r) => r.id)).toEqual([tid(1)]);
    expect(await search(tx, "quokka", B)).toEqual([]);
  }));
  it("survives odd input", () => as(KARIM, async (tx) => {
    for (const q of ["", " ", "a", "'", "\\", ":*", "& | !", "%_", "()", "<->", "🙂", "é", "x".repeat(5000), "a ".repeat(500), "99999999999"]) await search(tx, q);
  }));
  it("refuses anonymous visitors", async () => {
    const r = await db.query<{ a: boolean; b: boolean }>("select has_function_privilege('anon', 'public.search_all(uuid,text,text)', 'execute') a, has_function_privilege('anon', 'public.search_ids(uuid,text,text)', 'execute') b");
    expect(r.rows[0]).toEqual({ a: false, b: false });
  });
});

describe("search_tickets", () => {
  const numbers = async (tx: Transaction, q: string, org = ORG) => (await tx.query<{ number: number }>("select number from public.search_tickets($1, $2) order by number", [org, q])).rows.map((r) => r.number);
  it("finds by who asked, for staff only", async () => {
    await as(KARIM, async (tx) => {
      expect(await numbers(tx, "quokkason")).toEqual([9005]); // a customer
      expect(await numbers(tx, "alice")).toEqual(expect.arrayContaining([9001, 9002, 9004]));
    });
    await as(ALICE, async (tx) => expect(await numbers(tx, "sami")).not.toContain(9003));
  });
  it("forgives a typing mistake only when nothing matches as typed", () => as(KARIM, async (tx) => {
    expect(await numbers(tx, "narwhal")).toEqual([9001]);
    expect(await numbers(tx, "quoka")).toEqual(expect.arrayContaining([9001, 9002, 9003]));
  }));
  it("gives an outsider nothing", () => as(OUTSIDER, async (tx) => {
    expect(await numbers(tx, "quokka")).toEqual([]);
    expect((await tx.query("select * from public.search_ticket_ids($1, 'quokka')", [ORG])).rows).toEqual([]);
  }));
});
