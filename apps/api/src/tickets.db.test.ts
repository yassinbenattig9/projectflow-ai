/** Ticket rules: statuses, replies, bulk + undo, merge, split, links, problems, watchers, mentions, canned replies, views. */
import type { Transaction } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { ALICE, KARIM, LEILA, NADIA, OMAR, ORG, SAMI, SARAH, as, asMany, asRole, bootDb, db, id, one } from "./test/db";

beforeAll(bootDb, 180_000);

async function attempt(tx: Transaction, sql: string, params: unknown[] = []) {
  await tx.exec("savepoint a");
  try { const r = await tx.query(sql, params); await tx.exec("release savepoint a"); return r.affectedRows === 0 && /^\s*(update|delete)/i.test(sql) ? "no rows" : "ok"; }
  catch (e) { await tx.exec("rollback to savepoint a"); return (e as Error).message; }
}
const root = (tx: Transaction) => tx.exec("reset role; select set_config('request.jwt.claims', '', true)");
const val = async <T,>(tx: Transaction, sql: string, params: unknown[] = []) => Object.values((await tx.query<Record<string, T>>(sql, params)).rows[0] ?? {})[0] as T;
const list = async <T,>(tx: Transaction, sql: string, params: unknown[] = []) => (await tx.query<Record<string, T>>(sql, params)).rows.map((r) => Object.values(r)[0] as T);
type Ctx = { tx: Transaction; become: (uid: string) => Promise<void> };

/** A ticket opened by `who`, then handed to `owner` (null: back in the queue) with system rights. */
async function ticket({ tx, become }: Ctx, who: string, title: string, owner: string | null = KARIM, status = owner ? "assigned" : "queued", description = "") {
  await become(who);
  const t = await val<string>(tx, `insert into public.tickets (org_id, requester_id, title, description) values ($1, $2, $3, $4) returning id`, [ORG, who, title, description]);
  await root(tx);
  await tx.exec("set local session_replication_role = replica"); // straight to the state the test needs
  await tx.query(`update public.tickets set assignee_id = $2, status = $3::public.ticket_status, resolved_at = case when $3 in ('resolved', 'closed') then now() end,
    closed_at = case when $3 = 'closed' then now() end where id = $1`, [t, owner, status]);
  await tx.exec("set local session_replication_role = origin");
  await tx.query(`delete from public.notifications where entity_id = $1`, [t]);
  return t;
}
const run = (fn: (c: Ctx) => Promise<void>) => asMany((tx, become) => fn({ tx, become }));
const row = (tx: Transaction, t: string) => one<Record<string, any>>(tx, `select *, resolved_at is not null as was_resolved from public.tickets where id = $1`, [t]);
const told = (tx: Transaction, t: string) => list<string>(tx, `select user_id || ' ' || type from public.notifications where entity_id = $1 order by 1`, [t]);
/** Another workspace: Eve is its admin and Karim is not in it. */
async function otherOrg({ tx }: Ctx) {
  await root(tx);
  const uid = id(9), org = "00000000-0000-4000-a000-0000000000ee";
  await tx.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1, 'eve@other.test', '{"full_name":"Eve"}') on conflict do nothing`, [uid]);
  await tx.query(`insert into public.organizations (id, name, slug) values ($1, 'Other', 'other-tickets')`, [org]);
  await tx.query(`insert into public.memberships (org_id, user_id, role) values ($1, $2, 'admin')`, [org, uid]);
  return { uid, org };
}

describe("custom statuses", () => {
  it("sit on a core state, are written by managers and never bypass the core rules", () => run(async (c) => {
    const { tx, become } = c;
    const t = await ticket(c, ALICE, "Printer", KARIM, "in_progress");
    await become(KARIM);
    expect(await attempt(tx, `insert into public.ticket_statuses (org_id, core, name) values ($1, 'pending_user', 'Parts')`, [ORG])).toMatch(/row-level security/);
    await become(LEILA);
    const parts = await val<string>(tx, `insert into public.ticket_statuses (org_id, core, name, name_fr) values ($1, 'pending_user', 'Waiting for parts', 'En attente de pièces') returning id`, [ORG]);
    expect(await attempt(tx, `insert into public.ticket_statuses (org_id, core, name) values ($1, 'queued', 'Limbo')`, [ORG])).toMatch(/check constraint/);
    await become(KARIM);
    expect(await attempt(tx, `update public.tickets set status_id = $2 where id = $1`, [t, parts])).toMatch(/unknown status/); // still in progress
    expect(await attempt(tx, `update public.tickets set status = 'pending_user', status_id = $2 where id = $1`, [t, parts])).toBe("ok");
    expect((await row(tx, t)).status_id).toBe(parts);
    await tx.query(`update public.tickets set status = 'in_progress' where id = $1`, [t]);
    expect((await row(tx, t)).status_id).toBeNull();
    await become(OMAR);
    expect(await attempt(tx, `update public.tickets set status = 'pending_user', status_id = $2 where id = $1`, [t, parts])).toMatch(/not allowed|only the assigned/);
    const { uid, org } = await otherOrg(c);
    await become(uid);
    expect(await list(tx, `select id from public.ticket_statuses`)).toEqual([]);
    expect(await attempt(tx, `delete from public.ticket_statuses where id = $1`, [parts])).toBe("no rows");
    expect(await attempt(tx, `insert into public.canned_replies (org_id, title, body, set_status, set_status_id) values ($1, 'x', 'x', 'pending_user', $2)`, [org, parts])).toMatch(/unknown status/);
  }));
});

describe("a custom status is no way round the rules", () => {
  it("for the requester, a held assignee, a colleague, or with another workspace's status", () => run(async (c) => {
    const { tx, become } = c;
    const t = await ticket(c, ALICE, "Laptop order", KARIM, "in_progress");
    await become(LEILA);
    const add = (core: string, name: string) => val<string>(tx, `insert into public.ticket_statuses (org_id, core, name) values ($1, $2::public.ticket_status, $3) returning id`, [ORG, core, name]);
    const solved = await add("resolved", "Delivered"), doing = await add("in_progress", "Ordering"), other = await add("in_progress", "Packing");
    const both = (status: string, s: string | null) => attempt(tx, `update public.tickets set status = $2::public.ticket_status, status_id = $3 where id = $1`, [t, status, s]);
    const only = (s: string | null) => attempt(tx, `update public.tickets set status_id = $2 where id = $1`, [t, s]);

    await become(KARIM);
    expect(await only(doing)).toBe("ok");
    await become(ALICE);
    for (const r of [await only(other), await only(null), await only(solved), await both("resolved", solved)]) expect(r).toMatch(/only the assigned engineer|no rows/);
    await become(OMAR);
    for (const r of [await only(other), await only(null), await both("resolved", solved)]) expect(r).toMatch(/only the assigned engineer/);

    await become(KARIM);
    await tx.query(`select public.request_approval($1, $2::uuid[])`, [t, [LEILA]]);
    expect(await both("resolved", solved)).toMatch(/approv/i);
    expect(await only(solved)).toMatch(/unknown status/);
    expect(await attempt(tx, `select public.ticket_reply($1, 'done', p_status => 'resolved', p_status_id => $2)`, [t, solved])).toMatch(/approv/i);
    expect((await val<any>(tx, `select public.tickets_bulk(array[$1]::uuid[], $2)`, [t, JSON.stringify({ status: "resolved", status_id: solved })])).failed).toHaveLength(1);
    expect(await row(tx, t)).toMatchObject({ status: "in_progress", status_id: doing });

    const { uid, org } = await otherOrg(c);
    await become(uid);
    const theirs = await val<string>(tx, `insert into public.ticket_statuses (org_id, core, name) values ($1, 'in_progress', 'Theirs') returning id`, [org]);
    await become(KARIM);
    expect(await only(theirs)).toMatch(/unknown status/);
    await become(LEILA);
    expect(await only(theirs)).toMatch(/unknown status/);
  }));
});

describe("replying", () => {
  it("sends and resolves in one step, taking a ticket nobody owns", () => run(async (c) => {
    const { tx, become } = c;
    const t = await ticket(c, ALICE, "VPN", KARIM);
    await become(KARIM);
    await tx.query(`select public.ticket_reply($1, 'Done', p_status => 'resolved')`, [t]);
    expect(await row(tx, t)).toMatchObject({ status: "resolved", was_resolved: true });
    const free = await ticket(c, ALICE, "VPN 2", null);
    await become(SARAH);
    await tx.query(`select public.ticket_reply($1, 'Which one?', p_status => 'pending_user')`, [free]);
    expect(await row(tx, free)).toMatchObject({ status: "pending_user", assignee_id: SARAH });
  }));
  it("sends nothing when the move is refused", () => run(async (c) => {
    const { tx, become } = c;
    const t = await ticket(c, ALICE, "VPN", KARIM);
    await become(OMAR);
    expect(await attempt(tx, `select public.ticket_reply($1, 'Done', p_status => 'resolved')`, [t])).toMatch(/not allowed/);
    await become(ALICE);
    expect(await attempt(tx, `select public.ticket_reply($1, 'Done', p_status => 'resolved')`, [t])).toMatch(/not allowed/);
    expect(await attempt(tx, `select public.ticket_reply($1, 'psst', p_internal => true)`, [t])).toMatch(/row-level security/);
    await become(SAMI);
    expect(await attempt(tx, `select public.ticket_reply($1, 'hello')`, [t])).toMatch(/row-level security/);
    await root(tx);
    expect(await val(tx, `select count(*)::int from public.ticket_comments where ticket_id = $1`, [t])).toBe(0);
  }));
  it("lets a manager close any open ticket from the list, an agent only through resolved", () => run(async (c) => {
    const { tx, become } = c;
    const t = await ticket(c, ALICE, "Spam", KARIM);
    await become(KARIM);
    const close = () => val<any>(tx, `select public.tickets_bulk(array[$1]::uuid[], '{"status":"closed"}')`, [t]);
    expect((await close()).failed).toHaveLength(1);
    await become(LEILA);
    expect(await attempt(tx, `update public.tickets set status = 'closed' where id = $1`, [t])).toMatch(/not allowed/); // the API and rules keep the state machine
    expect((await close()).done).toEqual([t]);
  }));
});

describe("watchers and mentions", () => {
  it("give a member the ticket and its public side only", () => run(async (c) => {
    const { tx, become } = c;
    const t = await ticket(c, ALICE, "Payroll");
    await become(SAMI);
    expect(await attempt(tx, `insert into public.ticket_watchers (ticket_id, user_id) values ($1, $2)`, [t, SAMI])).toMatch(/row-level security/);
    await become(KARIM);
    await tx.query(`insert into public.ticket_watchers (ticket_id, user_id) values ($1, $2), ($1, $3)`, [t, SAMI, OMAR]);
    await tx.query(`insert into public.ticket_comments (ticket_id, author_id, body, is_internal) values ($1, $2, 'secret', true)`, [t, KARIM]);
    await tx.query(`insert into public.ticket_comments (ticket_id, author_id, body) values ($1, $2, 'public')`, [t, KARIM]);
    await become(SAMI);
    expect(await list(tx, `select id from public.tickets where id = $1`, [t])).toEqual([t]);
    expect(await list(tx, `select body from public.ticket_comments where ticket_id = $1`, [t])).toEqual(["public"]);
    await root(tx);
    expect(await told(tx, t)).toEqual([`${ALICE} ticket_comment`, `${OMAR} ticket_watch`, `${OMAR} ticket_watch`, `${SAMI} ticket_watch`].sort());
    await become(SAMI);
    expect(await attempt(tx, `delete from public.ticket_watchers where ticket_id = $1 and user_id = $2`, [t, OMAR])).toBe("no rows");
    expect(await attempt(tx, `delete from public.ticket_watchers where ticket_id = $1 and user_id = $2`, [t, SAMI])).toBe("ok");
    expect(await list(tx, `select id from public.tickets where id = $1`, [t])).toEqual([]);
  }));
  it("a mention adds a watcher; in a note, staff only; never someone of another workspace", () => run(async (c) => {
    const { tx, become } = c;
    const t = await ticket(c, ALICE, "Payroll");
    const { uid } = await otherOrg(c);
    await become(KARIM);
    await tx.query(`select public.ticket_reply($1, 'look', p_internal => true, p_mentions => $2)`, [t, [SAMI, SARAH, uid]]);
    await root(tx);
    expect(await list(tx, `select user_id from public.ticket_watchers where ticket_id = $1`, [t])).toEqual([SARAH]);
    await become(ALICE); // the requester doesn't learn who a note called in
    expect(await list(tx, `select user_id from public.ticket_watchers where ticket_id = $1`, [t])).toEqual([]);
    await root(tx);
    expect(await told(tx, t)).toEqual([`${SARAH} ticket_mention`]);
    await become(KARIM);
    await tx.query(`select public.ticket_reply($1, 'look', p_mentions => $2)`, [t, [SAMI]]);
    await become(SAMI); // now a watcher, but not one who can open the ticket to others
    await tx.query(`select public.ticket_reply($1, 'hi', p_mentions => $2)`, [t, [ALICE, id(7)]]);
    await root(tx);
    expect((await list(tx, `select user_id from public.ticket_watchers where ticket_id = $1 order by 1`, [t]))).toEqual([SARAH, SAMI, id(7)].sort());
    expect((await row(tx, t)).first_response_at).not.toBeNull();
    expect(await attempt(tx, `insert into public.ticket_watchers (ticket_id, user_id) values ($1, $2)`, [t, uid])).toMatch(/not a member/);
  }));
});

describe("bulk changes", () => {
  it("apply the caller's own rights ticket by ticket, and undo exactly", () => run(async (c) => {
    const { tx, become } = c;
    const a = await ticket(c, ALICE, "Case a", KARIM, "in_progress"), b = await ticket(c, ALICE, "Case b", SARAH, "in_progress");
    const before = await row(tx, a);
    await become(KARIM);
    const r = await val<any>(tx, `select public.tickets_bulk($1, '{"status":"resolved","priority":"high"}')`, [[a, b]]);
    expect(r.done).toEqual([a]);
    expect(r.failed).toMatchObject([{ id: b, error: expect.stringMatching(/only the assigned engineer|not allowed/) }]);
    expect((await row(tx, a)).status).toBe("resolved");
    await become(SARAH);
    expect(await attempt(tx, `select public.tickets_undo($1)`, [r.batch])).toMatch(/can no longer be undone/);
    await become(KARIM);
    expect((await val<any>(tx, `select public.tickets_undo($1)`, [r.batch])).done).toEqual([a]);
    const { updated_at: _1, ...after } = await row(tx, a), { updated_at: _2, ...was } = before;
    expect(after).toEqual(was);
    await root(tx);
    expect(await told(tx, a)).toEqual([]); // the "resolved" notice went with it
  }));
  it("does not undo over someone else's change", () => run(async (c) => {
    const { tx, become } = c;
    const a = await ticket(c, ALICE, "Case a", KARIM, "in_progress");
    await become(LEILA);
    const r = await val<any>(tx, `select public.tickets_bulk($1, $2)`, [[a], JSON.stringify({ assignee_id: SARAH })]);
    await become(SARAH);
    await tx.query(`update public.tickets set status = 'pending_user' where id = $1`, [a]);
    await become(LEILA);
    expect(await val<any>(tx, `select public.tickets_undo($1)`, [r.batch])).toMatchObject({ done: [], failed: [{ error: "it was changed since" }] });
    expect(await row(tx, a)).toMatchObject({ assignee_id: SARAH, status: "pending_user" });
  }));
  it("does not undo past an approval asked for since", () => run(async (c) => {
    const { tx, become } = c;
    const a = await ticket(c, ALICE, "Case a", KARIM, "in_progress");
    await become(KARIM);
    const r = await val<any>(tx, `select public.tickets_bulk($1, '{"status":"pending_user"}')`, [[a]]);
    await become(LEILA);
    await tx.query(`select public.request_approval($1, $2)`, [a, [NADIA]]);
    await become(KARIM);
    expect(await val<any>(tx, `select public.tickets_undo($1)`, [r.batch])).toMatchObject({ done: [], failed: [{ error: "it is waiting for an approval" }] });
    expect((await row(tx, a)).status).toBe("pending_user");
  }));
  it("labels, and undo of labels", () => run(async (c) => {
    const { tx, become } = c;
    const a = await ticket(c, ALICE, "Case a");
    await become(KARIM);
    const label = await val<string>(tx, `select id from public.labels where org_id = $1 limit 1`, [ORG]);
    const r = await val<any>(tx, `select public.tickets_bulk($1, $2)`, [[a], JSON.stringify({ add_label: label })]);
    expect(await list(tx, `select label_id from public.ticket_labels where ticket_id = $1`, [a])).toEqual([label]);
    await become(ALICE);
    expect(await list(tx, `select label_id from public.ticket_labels`)).toEqual([]);
    await become(KARIM);
    await tx.query(`select public.tickets_undo($1)`, [r.batch]);
    expect(await list(tx, `select label_id from public.ticket_labels where ticket_id = $1`, [a])).toEqual([]);
  }));
});

describe("merging", () => {
  it("closes the duplicate, tells its requester once, keeps notes internal and can be separated again", () => run(async (c) => {
    const { tx, become } = c;
    const keep = await ticket(c, ALICE, "Wifi down", KARIM, "in_progress"), dup = await ticket(c, SAMI, "No wifi", KARIM, "assigned");
    await become(KARIM);
    await tx.query(`insert into public.ticket_comments (ticket_id, author_id, body, is_internal) values ($1, $2, 'note', true)`, [dup, KARIM]);
    await tx.query(`insert into public.ticket_watchers (ticket_id, user_id) values ($1, $2), ($1, $3)`, [dup, OMAR, ALICE]);
    await tx.query(`select public.ticket_merge($1, $2)`, [keep, [dup]]);
    expect(await row(tx, dup)).toMatchObject({ status: "closed", merged_into: keep });
    expect((await list<string>(tx, `select public.ticket_family($1)`, [keep])).sort()).toEqual([keep, dup].sort());
    await root(tx);
    expect((await told(tx, dup)).filter((x) => x.startsWith(SAMI))).toEqual([`${SAMI} ticket_comment`]);
    expect(await list(tx, `select user_id from public.ticket_watchers where ticket_id = $1`, [keep])).toEqual([OMAR]); // Alice is not staff: no new access
    await become(ALICE);
    expect(await list(tx, `select public.ticket_family($1)`, [keep])).toEqual([keep, dup].slice(0, 2)); // she already watched the duplicate
    expect(await list(tx, `select body from public.ticket_comments where is_internal`)).toEqual([]);
    await become(SAMI);
    expect(await list(tx, `select id from public.tickets where id = $1`, [keep])).toEqual([]);

    // an answer on the duplicate does not reopen it: it reaches the kept ticket
    await become(KARIM);
    await tx.query(`update public.tickets set status = 'resolved' where id = $1`, [keep]);
    await root(tx);
    expect((await told(tx, dup)).filter((x) => x === `${SAMI} ticket_status`)).toHaveLength(1); // promised when it was merged
    await become(SAMI);
    await tx.query(`select public.ticket_reply($1, 'still broken')`, [dup]);
    await root(tx);
    expect((await row(tx, keep)).status).toBe("in_progress");
    expect((await row(tx, dup)).status).toBe("closed");
    expect(await told(tx, keep)).toContain(`${KARIM} ticket_comment`);
    await become(SARAH);
    expect(await attempt(tx, `select public.ticket_reply($1, 'x')`, [dup])).toMatch(/merged into another/);

    await tx.query(`select public.ticket_unmerge($1)`, [dup]);
    expect(await row(tx, dup)).toMatchObject({ status: "assigned", merged_into: null, assignee_id: KARIM });
    expect(await list(tx, `select user_id from public.ticket_watchers where ticket_id = $1`, [keep])).toEqual([]);
  }));
  it("refuses other workspaces, requesters, chains and itself", () => run(async (c) => {
    const { tx, become } = c;
    const a = await ticket(c, ALICE, "Case a"), b = await ticket(c, ALICE, "Case b"), d = await ticket(c, ALICE, "Case d");
    const { uid, org } = await otherOrg(c);
    await become(uid);
    const theirs = await val<string>(tx, `insert into public.tickets (org_id, requester_id, title) values ($1, $2, 'theirs') returning id`, [org, uid]);
    for (const [keep, drop] of [[theirs, a], [a, theirs], [a, b]]) expect(await attempt(tx, `select public.ticket_merge($1, $2)`, [keep, [drop]])).toMatch(/could not find/);
    expect(await attempt(tx, `insert into public.ticket_links (ticket_id, other_id, kind) values ($1, $2, 'related')`, [theirs, a])).toMatch(/could not find/);
    expect(await attempt(tx, `select public.tickets_bulk($1, '{"priority":"low"}')`, [[a]])).toMatch(/could not find/);
    await become(ALICE);
    expect(await attempt(tx, `select public.ticket_merge($1, $2)`, [a, [b]])).toMatch(/could not find/);
    await become(KARIM);
    expect(await attempt(tx, `select public.ticket_merge($1, $2)`, [a, [a]])).toMatch(/two different/);
    expect(await attempt(tx, `select public.ticket_merge($1, $2)`, [a, [theirs]])).toMatch(/could not find/);
    await tx.query(`select public.ticket_merge($1, $2)`, [a, [b]]);
    expect(await attempt(tx, `select public.ticket_merge($1, $2)`, [b, [d]])).toMatch(/merged into another/);
    expect(await attempt(tx, `update public.tickets set merged_into = null where id = $1`, [b])).toMatch(/permission denied/);
    await become(LEILA);
    expect(await attempt(tx, `update public.tickets set status = 'in_progress' where id = $1`, [b])).toMatch(/merged into another/);
  }));
});

describe("splitting and linking", () => {
  it("a note becomes a staff ticket, never the requester's", () => run(async (c) => {
    const { tx, become } = c;
    const t = await ticket(c, ALICE, "Two things");
    await become(KARIM);
    const note = await val<string>(tx, `insert into public.ticket_comments (ticket_id, author_id, body, is_internal) values ($1, $2, 'secret', true) returning id`, [t, KARIM]);
    const mine = await val<string>(tx, `insert into public.ticket_comments (ticket_id, author_id, body) values ($1, $2, 'my words') returning id`, [t, KARIM]);
    await become(ALICE);
    const msg = await val<string>(tx, `insert into public.ticket_comments (ticket_id, author_id, body) values ($1, $2, 'and the phone') returning id`, [t, ALICE]);
    await become(KARIM);
    expect((await row(tx, await val<string>(tx, `select public.ticket_split($1, 'Karim said')`, [mine]))).requester_id).toBe(KARIM); // never put in Alice's mouth
    const fromNote = await val<string>(tx, `select public.ticket_split($1, 'From note')`, [note]), fromMsg = await val<string>(tx, `select public.ticket_split($1, 'Phone')`, [msg]);
    expect((await row(tx, fromNote)).requester_id).toBe(KARIM);
    expect(await row(tx, fromMsg)).toMatchObject({ requester_id: ALICE, description: "and the phone" });
    expect(await list(tx, `select kind from public.ticket_links where other_id = $1`, [t])).toEqual(["related", "related", "related"]);
    await become(ALICE);
    expect(await list(tx, `select id from public.tickets where id = any ($1)`, [[fromNote, fromMsg]])).toEqual([fromMsg]);
    expect(await list(tx, `select kind from public.ticket_links`)).toEqual([]);
    expect(await attempt(tx, `select public.ticket_split($1, 'x')`, [msg])).toMatch(/could not find/);
  }));
  it("a problem resolves its incidents together and never nests", () => run(async (c) => {
    const { tx, become } = c;
    const p = await ticket(c, KARIM, "Mail server", KARIM, "in_progress"), a = await ticket(c, ALICE, "No mail", SARAH), b = await ticket(c, SAMI, "Mail slow", null);
    await become(SARAH);
    await tx.query(`insert into public.ticket_links (ticket_id, other_id, kind) values ($1, $3, 'incident'), ($2, $3, 'incident')`, [a, b, p]);
    expect(await attempt(tx, `insert into public.ticket_links (ticket_id, other_id, kind) values ($1, $2, 'incident')`, [p, a])).toMatch(/cannot be an incident|duplicate/);
    expect(await attempt(tx, `select public.problem_resolve($1, 'Fixed')`, [p])).toMatch(/only the assigned/);
    await become(KARIM);
    expect(await val(tx, `select public.problem_resolve($1, 'Fixed')`, [p])).toEqual({ done: 2, skipped: [] });
    for (const t of [p, a, b]) expect((await row(tx, t)).status).toBe("resolved");
  }));
});

describe("canned replies and views", () => {
  it("personal ones are private, shared ones belong to managers", () => run(async (c) => {
    const { tx, become } = c;
    await become(KARIM);
    await tx.query(`insert into public.canned_replies (org_id, owner_id, title, body) values ($1, $2, 'mine', 'x')`, [ORG, KARIM]);
    expect(await attempt(tx, `insert into public.canned_replies (org_id, title, body) values ($1, 'all', 'x')`, [ORG])).toMatch(/row-level security/);
    expect(await attempt(tx, `insert into public.canned_replies (org_id, owner_id, title, body) values ($1, $2, 'x', 'x')`, [ORG, SARAH])).toMatch(/row-level security/);
    await tx.query(`insert into public.ticket_views (org_id, name) values ($1, 'mine')`, [ORG]);
    await tx.query(`insert into public.ticket_views (org_id, name, shared) values ($1, 'team', true)`, [ORG]);
    await become(LEILA);
    await tx.query(`insert into public.canned_replies (org_id, title, body) values ($1, 'all', 'x')`, [ORG]);
    await become(SARAH);
    expect(await list(tx, `select title from public.canned_replies where title in ('mine', 'all')`)).toEqual(["all"]);
    expect(await list(tx, `select name from public.ticket_views where name in ('mine', 'team')`)).toEqual(["team"]);
    expect(await attempt(tx, `update public.ticket_views set name = 'x' where name = 'team'`)).toBe("no rows");
    await become(ALICE);
    expect(await list(tx, `select title from public.canned_replies`)).toEqual([]);
    expect(await list(tx, `select name from public.ticket_views`)).toEqual([]);
  }));
});

describe("duplicates and satisfaction", () => {
  it("spots a likely duplicate among open tickets", () => run(async (c) => {
    const { tx, become } = c;
    const t = await ticket(c, ALICE, "Badge reader broken at the north entrance"), other = await ticket(c, SAMI, "North entrance badge reader does not work");
    const like = (x: string | null) => list(tx, `select id from public.ticket_similar($1, 'badge reader north entrance broken', $2)`, [ORG, x]);
    await become(KARIM);
    expect(await like(t)).toEqual([other]);
    await tx.query(`insert into public.ticket_links (ticket_id, other_id, kind) values ($1, $2, 'related')`, [t, other]);
    expect(await like(t)).toEqual([]); // already linked
    await become(ALICE);
    expect(await like(null)).toEqual([t]); // hers only
  }));
  it("reports ratings: an agent sees their own, a requester nothing", () => run(async (c) => {
    const { tx, become } = c;
    const t = await ticket(c, ALICE, "Case x", KARIM, "resolved");
    await become(ALICE);
    await tx.query(`update public.tickets set status = 'closed', rating = 5, rating_comment = 'great' where id = $1`, [t]);
    const report = () => val<any>(tx, `select public.satisfaction_report($1, now() - interval '1 minute', now() + interval '1 minute')`, [ORG]);
    expect(await attempt(tx, `select public.satisfaction_report($1, now(), now())`, [ORG])).toMatch(/only support staff/);
    await become(KARIM);
    expect(await report()).toMatchObject({ rated: 1, avg: 5, agents: [{ id: KARIM }], ratings: [{ comment: "great" }] });
    await become(SARAH);
    expect(await report()).toMatchObject({ rated: 0, ratings: [] });
    await become(LEILA);
    expect((await report()).rated).toBe(1);
  }));
});

describe("who can watch a ticket live", () => {
  it("staff of its workspace, for a well-formed topic", async () => {
    const t = (await db.query<{ id: string }>(`select id from public.tickets where org_id = $1 limit 1`, [ORG])).rows[0]!.id;
    const can = (uid: string, topic: string) => as(uid, (tx) => val(tx, `select public.can_watch_ticket($1)`, [topic]));
    expect(await can(KARIM, `ticket:${t}`)).toBe(true);
    expect(await can(ALICE, `ticket:${t}`)).toBe(false);
    expect(await can(KARIM, "ticket:nope")).toBe(false);
    await expect(asRole("anon", null, (tx) => tx.query(`select public.can_watch_ticket('ticket:x')`))).rejects.toThrow(/permission denied/);
  });
});
