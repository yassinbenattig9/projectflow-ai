/** Approvals on tickets: staff request, named approvers decide step by step, the ticket waits. Harness: src/test/db.ts. */
import type { Transaction } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { ALICE, KARIM, LEILA, NADIA, ORG, SAMI, SARAH, asMany, bootDb, one } from "./test/db";

beforeAll(bootDb, 120_000);

const OTHER = "00000000-0000-4000-a000-0000000000f5";
const BOB = "10000000-0000-4000-a000-0000000000f5";
const arr = (...ids: string[]) => `{${ids.join(",")}}`;

type Become = (uid: string) => Promise<void>;
interface Approval { id: string; step: number; approver_id: string; decision: string }

/** Run a statement; "ok" or the error text, without aborting the transaction. */
async function attempt(tx: Transaction, sql: string, params: unknown[] = []) {
  await tx.exec("savepoint s");
  try { await tx.query(sql, params); await tx.exec("release savepoint s"); return "ok"; }
  catch (e) { await tx.exec("rollback to savepoint s"); return String(e); }
}

/** Alice opens a request; Leila (manager) hands it to Karim so it sits in `assigned`. Ends as Karim. */
async function ticket(tx: Transaction, become: Become) {
  await become(ALICE);
  const { id } = await one<{ id: string }>(tx,
    `insert into public.tickets (org_id, title, description, priority, requester_id) values ($1, 'Access to payroll folder', 'Need it for the audit', 'normal', $2) returning id`, [ORG, ALICE]);
  await become(LEILA);
  await tx.query(`update public.tickets set assignee_id = $2 where id = $1`, [id, KARIM]);
  await become(KARIM);
  return id;
}
const request = (tx: Transaction, t: string, ids: string[], step: number | null = null) =>
  tx.query<Approval>(`select * from public.request_approval($1, $2::uuid[], $3)`, [t, arr(...ids), step]).then((r) => r.rows);
const decide = (tx: Transaction, id: string, approve: boolean, comment: string | null = null) =>
  attempt(tx, `select public.decide_approval($1, $2, $3)`, [id, approve, comment]);
const chain = (tx: Transaction, t: string) =>
  tx.query<Approval & { actionable: boolean }>(`select a.*, public.approval_actionable(a) actionable from public.ticket_approvals a where ticket_id = $1 order by step, approver_id`, [t]).then((r) => r.rows);
const moveTo = (tx: Transaction, t: string, status: string) => attempt(tx, `update public.tickets set status = $2 where id = $1`, [t, status]);
/** Every notification on the ticket, read past RLS (callers `become` someone again afterwards). */
const notes = async (tx: Transaction, t: string, type: string) =>
  (await tx.exec("reset role"), tx).query<{ user_id: string; title: string }>(`select user_id, title from public.notifications where entity_id = $1 and type = $2 order by created_at, user_id`, [t, type]).then((r) => r.rows);

describe("requesting approvals", () => {
  it("is for support staff only, with approvers from the same organization", async () => {
    const r = await asMany(async (tx, become) => {
      const t = await ticket(tx, become);
      await become(ALICE);
      const requester = await attempt(tx, `select public.request_approval($1, $2::uuid[])`, [t, arr(SAMI)]);
      await become(SAMI);
      const otherRequester = await attempt(tx, `select public.request_approval($1, $2::uuid[])`, [t, arr(SAMI)]);
      await become(KARIM);
      const self = await attempt(tx, `select public.request_approval($1, $2::uuid[])`, [t, arr(ALICE)]);
      const stranger = await attempt(tx, `select public.request_approval($1, $2::uuid[])`, [t, arr("10000000-0000-4000-a000-0000000000ee")]);
      const none = await attempt(tx, `select public.request_approval($1, '{}'::uuid[])`, [t]);
      const direct = await attempt(tx, `insert into public.ticket_approvals (org_id, ticket_id, step, approver_id) values ($1, $2, 1, $3)`, [ORG, t, SAMI]);
      const ok = await request(tx, t, [SAMI, SAMI]);
      return { requester, otherRequester, self, stranger, none, direct, ok };
    });
    expect(r.requester).toMatch(/only support staff can request an approval/);
    expect(r.otherRequester).toMatch(/only support staff can request an approval/);
    expect(r.self).toMatch(/the requester cannot approve their own ticket/);
    expect(r.stranger).toMatch(/approvers must be members of this organization/);
    expect(r.none).toMatch(/choose between 1 and 10 approvers/);
    expect(r.direct).toMatch(/permission denied/);
    expect(r.ok.map((a) => [a.step, a.approver_id, a.decision])).toEqual([[1, SAMI, "pending"]]);
  });
});

describe("deciding", () => {
  it("only the named approver decides, once, and only when their step is up", async () => {
    const r = await asMany(async (tx, become) => {
      const t = await ticket(tx, become);
      const [s1] = await request(tx, t, [SAMI]);
      const [s2] = await request(tx, t, [LEILA]);
      await become(LEILA);
      const early = await decide(tx, s2!.id, true);
      const notMine = await decide(tx, s1!.id, true);
      await become(KARIM);
      const staff = await decide(tx, s1!.id, true);
      await become(SAMI);
      const ok = await decide(tx, s1!.id, true, "Fine by HR");
      const twice = await decide(tx, s1!.id, false, "changed my mind");
      await become(LEILA);
      const now = await decide(tx, s2!.id, true);
      return { early, notMine, staff, ok, twice, now };
    });
    expect(r.early).toMatch(/earlier approval steps are still pending/);
    expect(r.notMine).toMatch(/only the named approver can decide/);
    expect(r.staff).toMatch(/only the named approver can decide/);
    expect(r.ok).toBe("ok");
    expect(r.twice).toMatch(/this approval is already decided/);
    expect(r.now).toBe("ok");
  });

  it("runs steps in order: all approvers of a step must approve before the next one is asked", async () => {
    const r = await asMany(async (tx, become) => {
      const t = await ticket(tx, become);
      const [a] = await request(tx, t, [SAMI]);
      const [b] = await request(tx, t, [NADIA], 1); // parallel with Sami
      await request(tx, t, [LEILA]); // step 2
      const closed = await attempt(tx, `select public.request_approval($1, $2::uuid[], 0)`, [t, arr(SARAH)]);
      const before = (await chain(tx, t)).map((x) => [x.step, x.approver_id, x.actionable]);
      const leilaAskedEarly = (await notes(tx, t, "approval_requested")).filter((n) => n.user_id === LEILA).length;
      await become(SAMI);
      await decide(tx, a!.id, true);
      const afterOne = (await chain(tx, t)).find((x) => x.approver_id === LEILA)!.actionable;
      await become(NADIA);
      await decide(tx, b!.id, true);
      const afterBoth = (await chain(tx, t)).find((x) => x.approver_id === LEILA)!.actionable;
      await become(KARIM);
      const asked = (await notes(tx, t, "approval_requested")).map((n) => n.user_id).sort();
      await become(KARIM);
      return { closed, before, leilaAskedEarly, afterOne, afterBoth, asked };
    });
    expect(r.closed).toMatch(/this approval step is already decided/);
    expect(r.before).toEqual([[1, SAMI, true], [1, NADIA, true], [2, LEILA, false]]);
    expect(r.leilaAskedEarly).toBe(0);
    expect(r.afterOne).toBe(false);
    expect(r.afterBoth).toBe(true);
    expect(r.asked).toEqual([LEILA, NADIA, SAMI].sort());
  });
});

describe("ticket gating", () => {
  it("blocks starting or resolving the ticket while an approval is pending, then lets it go", async () => {
    const r = await asMany(async (tx, become) => {
      const t = await ticket(tx, become);
      const [a] = await request(tx, t, [SAMI]);
      const gate = async () => (await one<{ g: string | null }>(tx, `select public.approval_gate(t) g from public.tickets t where id = $1`, [t])).g;
      const pending = await gate();
      const blocked = await moveTo(tx, t, "in_progress");
      await become(SAMI);
      await decide(tx, a!.id, true);
      await become(KARIM);
      const open = await gate();
      const started = await moveTo(tx, t, "in_progress");
      // a new approval mid-work blocks resolving too
      await request(tx, t, [LEILA]);
      const resolve = await moveTo(tx, t, "resolved");
      return { pending, blocked, open, started, resolve };
    });
    expect(r.pending).toBe("pending");
    expect(r.blocked).toMatch(/This ticket is waiting for approval\. It can move on once every approver has approved\./);
    expect(r.open).toBeNull();
    expect(r.started).toBe("ok");
    expect(r.resolve).toMatch(/This ticket is waiting for approval/);
  });
});

describe("rejection", () => {
  it("withdraws the rest of the chain, tells the requester (not as an SLA reply), logs it in the timeline, and keeps the ticket blocked", async () => {
    const r = await asMany(async (tx, become) => {
      const t = await ticket(tx, become);
      const [a] = await request(tx, t, [SAMI]);
      await request(tx, t, [LEILA]);
      await become(SAMI);
      const noReason = await decide(tx, a!.id, false, "  ");
      const rejected = await decide(tx, a!.id, false, "No budget this quarter");
      await become(KARIM);
      const left = (await chain(tx, t)).map((x) => [x.approver_id, x.decision]);
      const comments = (await one<{ n: number }>(tx, `select count(*)::int n from public.ticket_comments where ticket_id = $1`, [t])).n;
      const event = await one<{ actor_id: string; to_value: string }>(tx,
        `select actor_id, to_value from public.ticket_events where ticket_id = $1 and type = 'approval_rejected'`, [t]);
      const { status, first_response_at, gate } = await one<{ status: string; first_response_at: string | null; gate: string }>(tx,
        `select status, first_response_at, public.approval_gate(t) gate from public.tickets t where id = $1`, [t]);
      const blocked = await moveTo(tx, t, "in_progress");
      const replied = (await notes(tx, t, "ticket_comment")).filter((n) => /^New reply/.test(n.title)).map((n) => n.user_id);
      const decided = (await notes(tx, t, "approval_decided")).map((n) => [n.user_id, n.title]);
      // the requester can still drop it
      await become(ALICE);
      const cancel = await moveTo(tx, t, "cancelled");
      return { noReason, rejected, left, comments, event, status, first_response_at, gate, blocked, replied, decided, cancel };
    });
    expect(r.noReason).toMatch(/say why you reject this request/);
    expect(r.rejected).toBe("ok");
    expect(r.left).toEqual([[SAMI, "rejected"]]);
    expect(r.comments).toBe(0);
    expect(r.event).toEqual({ actor_id: SAMI, to_value: "No budget this quarter" }); // the reason only; the UI words it
    expect(r.status).toBe("assigned");
    expect(r.first_response_at).toBeNull();
    expect(r.gate).toBe("rejected");
    expect(r.blocked).toMatch(/The approval was rejected\. Request a new approval before work goes on\./);
    expect(r.replied).toEqual([]);
    expect(r.decided.sort()).toEqual([[ALICE, expect.stringMatching(/^Approval rejected on TCK-\d+$/)], [KARIM, expect.stringMatching(/^Approval rejected on TCK-\d+$/)]]);
    expect(r.cancel).toBe("ok");
  });

  it("starts over with a new approval after a rejection", async () => {
    const r = await asMany(async (tx, become) => {
      const t = await ticket(tx, become);
      const [a] = await request(tx, t, [SAMI]);
      await become(SAMI);
      await decide(tx, a!.id, false, "Ask finance first");
      await become(KARIM);
      const [b] = await request(tx, t, [NADIA]);
      const actionable = (await chain(tx, t)).find((x) => x.id === b!.id)!.actionable;
      await become(NADIA);
      await decide(tx, b!.id, true);
      await become(KARIM);
      return { step: b!.step, actionable, started: await moveTo(tx, t, "in_progress") };
    });
    expect(r).toEqual({ step: 2, actionable: true, started: "ok" });
  });
});

describe("visibility", () => {
  it("shows the chain to the requester, staff and the approver; other requesters see nothing", async () => {
    const r = await asMany(async (tx, become) => {
      const t = await ticket(tx, become);
      const count = async () => (await one<{ n: number }>(tx, `select count(*)::int n from public.ticket_approvals where ticket_id = $1`, [t])).n;
      const sees = async () => (await one<{ n: number }>(tx, `select count(*)::int n from public.tickets where id = $1`, [t])).n;
      await become(SAMI);
      const before = { chain: await count(), ticket: await sees() };
      await become(KARIM);
      await request(tx, t, [SAMI]);
      await request(tx, t, [NADIA]);
      await become(ALICE);
      const requester = await count();
      await become(SARAH);
      const staff = await count();
      await become(SAMI);
      const approver = { chain: await count(), ticket: await sees() };
      const update = (await tx.query(`update public.tickets set title = 'hijacked' where id = $1`, [t])).affectedRows;
      return { before, requester, staff, approver, update };
    });
    expect(r.before).toEqual({ chain: 0, ticket: 0 });
    expect(r.requester).toBe(2);
    expect(r.staff).toBe(2);
    expect(r.approver).toEqual({ chain: 2, ticket: 1 });
    expect(r.update).toBe(0);
  });

  it("keeps a second organization out", async () => {
    const r = await asMany(async (tx, become) => {
      await tx.query(`insert into public.organizations (id, name, slug) values ($1, 'Beta', 'beta-approvals')`, [OTHER]);
      await tx.query(`insert into auth.users (id, email) values ($1, 'bob@beta-approvals.test')`, [BOB]);
      await tx.query(`insert into public.memberships (org_id, user_id, role) values ($1, $2, 'admin')`, [OTHER, BOB]);
      const t = await ticket(tx, become);
      const [a] = await request(tx, t, [SAMI]);
      const foreignApprover = await attempt(tx, `select public.request_approval($1, $2::uuid[])`, [t, arr(BOB)]);
      await become(BOB);
      const seen = (await one<{ n: number }>(tx, `select count(*)::int n from public.ticket_approvals`)).n;
      const req = await attempt(tx, `select public.request_approval($1, $2::uuid[])`, [t, arr(BOB)]);
      const dec = await decide(tx, a!.id, true);
      return { foreignApprover, seen, req, dec };
    });
    expect(r.foreignApprover).toMatch(/approvers must be members of this organization/);
    expect(r.seen).toBe(0);
    expect(r.req).toMatch(/only support staff can request an approval/);
    expect(r.dec).toMatch(/only the named approver can decide/);
  });
});

describe("timeline", () => {
  it("logs each request and decision as a ticket event the requester can read", async () => {
    const r = await asMany(async (tx, become) => {
      const t = await ticket(tx, become);
      const [a] = await request(tx, t, [SAMI]);
      await become(SAMI);
      await decide(tx, a!.id, true, "Fine by HR");
      await become(ALICE);
      return (await tx.query<{ actor_id: string; type: string; from_value: string | null; to_value: string | null }>(
        `select actor_id, type, from_value, to_value from public.ticket_events where ticket_id = $1 and type like 'approval_%' order by id`, [t])).rows;
    });
    expect(r).toEqual([
      { actor_id: KARIM, type: "approval_requested", from_value: "1", to_value: SAMI },
      { actor_id: SAMI, type: "approval_approved", from_value: null, to_value: "Fine by HR" },
    ]);
  });
});

describe("notifications and audit", () => {
  it("asks actionable approvers, tells requester and assignee of decisions, and audits every change", async () => {
    const r = await asMany(async (tx, become) => {
      const t = await ticket(tx, become);
      const [a] = await request(tx, t, [SAMI]);
      const [b] = await request(tx, t, [LEILA]);
      await become(SAMI);
      await decide(tx, a!.id, true, "OK");
      await become(LEILA);
      await decide(tx, b!.id, true);
      const asked = (await notes(tx, t, "approval_requested")).map((n) => [n.user_id, n.title.replace(/\d+/, "N")]);
      await tx.exec("reset role");
      const decided = (await notes(tx, t, "approval_decided")).map((n) => [n.user_id, n.title.replace(/\d+/, "N")]);
      const audit = (await tx.query<{ action: string; actor_id: string }>(
        `select action, actor_id from public.audit_log where entity = 'ticket_approvals' and entity_id in ($1, $2) order by id`, [a!.id, b!.id])).rows;
      return { asked, decided, audit };
    });
    // one transaction: equal timestamps, so compare as sorted lists
    expect(r.asked.sort()).toEqual([[LEILA, "Approval needed: TCK-N"], [SAMI, "Approval needed: TCK-N"]]);
    expect(r.decided.sort()).toEqual([
      [ALICE, "All approvals granted on TCK-N"], [ALICE, "Approval granted on TCK-N"],
      [KARIM, "All approvals granted on TCK-N"], [KARIM, "Approval granted on TCK-N"],
    ]);
    expect(r.audit).toEqual([
      { action: "insert", actor_id: KARIM }, { action: "insert", actor_id: KARIM },
      { action: "update", actor_id: SAMI }, { action: "update", actor_id: LEILA },
    ]);
  });
});

describe("separation of duties", () => {
  it("nobody approves what they asked for, whichever way they try", () => asMany(async (tx, become) => {
    const t = await ticket(tx, become);
    expect(await attempt(tx, `select public.request_approval($1, $2::uuid[])`, [t, arr(SAMI, KARIM)])).toMatch(/cannot name yourself/);
    const [a] = await request(tx, t, [SAMI]);
    await become(SAMI);
    expect(await attempt(tx, `select public.reassign_approval($1, $2)`, [a!.id, KARIM])).toMatch(/asked for an approval cannot give it/);
    await become(LEILA);
    expect(await attempt(tx, `select public.reassign_approval($1, $2)`, [a!.id, LEILA])).toMatch(/yourself|cannot/);
    // even a row that got there some other way
    await tx.exec("reset role"); await tx.exec("alter table public.ticket_approvals disable trigger user");
    await tx.query(`update public.ticket_approvals set approver_id = requested_by where id = $1`, [a!.id]);
    await tx.exec("alter table public.ticket_approvals enable trigger user");
    await become(KARIM);
    expect(await decide(tx, a!.id, true)).toMatch(/cannot approve your own request/);
  }));

  it("whoever works on the ticket can't withdraw an approval; another requester or a manager can", () => asMany(async (tx, become) => {
    const t = await ticket(tx, become);
    const [a] = await request(tx, t, [SAMI]);
    expect(await attempt(tx, `select public.withdraw_approval($1)`, [a!.id])).toMatch(/you work on this ticket/);
    await become(LEILA); expect(await attempt(tx, `select public.withdraw_approval($1)`, [a!.id])).toBe("ok");
    await become(SARAH);
    const [b] = await request(tx, t, [SAMI]);
    expect(await attempt(tx, `select public.withdraw_approval($1)`, [b!.id])).toBe("ok");
  }));

  it("after a rejection a manager has to be among the approvers, and stay there", () => asMany(async (tx, become) => {
    const t = await ticket(tx, become);
    const [a] = await request(tx, t, [LEILA]);
    await become(LEILA); expect(await decide(tx, a!.id, false, "No budget")).toBe("ok");
    await become(SARAH);
    expect(await attempt(tx, `select public.request_approval($1, $2::uuid[])`, [t, arr(SAMI)])).toMatch(/name at least one manager/);
    const again = await request(tx, t, [SAMI, NADIA]);
    const lead = again.find((x) => x.approver_id === NADIA)!;
    expect(await attempt(tx, `select public.withdraw_approval($1)`, [lead.id])).toMatch(/only a manager can withdraw/);
    await become(SAMI); expect(await decide(tx, again.find((x) => x.approver_id === SAMI)!.id, true)).toBe("ok");
    await become(KARIM); expect(await moveTo(tx, t, "in_progress")).toMatch(/approval/);
    await become(NADIA); expect(await decide(tx, lead.id, true)).toBe("ok");
    await become(KARIM); expect(await moveTo(tx, t, "in_progress")).toBe("ok");
  }));
});
