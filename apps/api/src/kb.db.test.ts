/** Knowledge base rules: visibility, who writes, archive, votes, versions, search, deflections, org isolation. */
import type { Transaction } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { ALICE, KARIM, LEILA, ORG, SAMI, as, asMany, bootDb, db, fails, one } from "./test/db";

beforeAll(bootDb, 120_000);

const OUTLOOK = "6b100000-0000-4000-a000-000000000005"; // published, everyone
const RUNBOOK = "6b100000-0000-4000-a000-000000000015"; // published, staff only
const DRAFT = "6b100000-0000-4000-a000-000000000016"; // draft
const MFA = "6b100000-0000-4000-a000-000000000002"; // English only
const PASSWORD = "6b100000-0000-4000-a000-000000000001", PASSWORD_FR = "6b100000-0000-4000-a000-000000000021";
const OTHER_ORG = "00000000-0000-4000-a000-0000000000ff";
const STRANGER = "10000000-0000-4000-a000-0000000000ff";

const ids = async (tx: Transaction, sql: string, params: unknown[] = []) => (await tx.query<{ id: string }>(sql, params)).rows.map((r) => r.id);
/** Runs a statement that may fail without aborting the transaction; returns the error text or "ok". */
const attempt = async (tx: Transaction, sql: string, params: unknown[] = []) => {
  await tx.exec("savepoint s");
  try { await tx.query(sql, params); await tx.exec("release savepoint s"); return "ok"; }
  catch (e) { await tx.exec("rollback to savepoint s"); return String(e); }
};
const newArticle = (tx: Transaction, title: string, body: string, status = "published", audience = "everyone") =>
  one<{ id: string; slug: string }>(tx, `insert into public.kb_articles (org_id, title, body, status, audience) values ($1, $2, $3, $4, $5) returning id, slug`,
    [ORG, title, body, status, audience]);

describe("seed", () => {
  it("loads categories and articles", async () => {
    const r = await db.query<{ n: number; pub: number }>(`select count(*)::int n, count(*) filter (where status = 'published')::int pub from public.kb_articles`);
    expect(r.rows[0]!.n).toBeGreaterThanOrEqual(12);
    expect(r.rows[0]!.pub).toBeGreaterThanOrEqual(12);
    const v = await db.query(`select 1 from public.kb_article_versions where article_id = '6b100000-0000-4000-a000-000000000004'`);
    expect(v.rows).toHaveLength(1);
  });
});

describe("visibility", () => {
  it("shows requesters only published articles meant for everyone", async () => {
    const seen = await as(ALICE, (tx) => ids(tx, `select id from public.kb_articles`));
    expect(seen).toContain(OUTLOOK);
    expect(seen).not.toContain(RUNBOOK);
    expect(seen).not.toContain(DRAFT);
    expect(await as(ALICE, (tx) => ids(tx, `select id from public.kb_article_versions`))).toEqual([]);
  });

  it("shows staff drafts and staff-only articles", async () => {
    const seen = await as(KARIM, (tx) => ids(tx, `select id from public.kb_articles`));
    expect(seen).toEqual(expect.arrayContaining([OUTLOOK, RUNBOOK, DRAFT]));
  });

  it("keeps other organisations out", async () => {
    const seen = await asMany(async (tx, become) => {
      await tx.query(`insert into auth.users (id, email) values ($1, 'x@other.test')`, [STRANGER]);
      await tx.query(`insert into public.organizations (id, name, slug) values ($1, 'Other', 'other')`, [OTHER_ORG]);
      await tx.query(`insert into public.memberships (org_id, user_id, role) values ($1, $2, 'admin')`, [OTHER_ORG, STRANGER]);
      await become(STRANGER);
      return {
        articles: await ids(tx, `select id from public.kb_articles`),
        categories: await ids(tx, `select id from public.kb_categories`),
        search: await ids(tx, `select id from public.kb_search($1, 'outlook password')`, [ORG]),
        deflections: await ids(tx, `select id from public.kb_deflections`),
      };
    });
    expect(seen).toEqual({ articles: [], categories: [], search: [], deflections: [] });
  });
});

describe("writing", () => {
  it("lets staff write and derives a stable slug", async () => {
    const a = await as(KARIM, async (tx) => {
      const a = await newArticle(tx, "Réinitialiser le mot de passe Sage", "Steps");
      await tx.query(`update public.kb_articles set title = 'Something else' where id = $1`, [a.id]);
      return one<{ slug: string; author_id: string; published_at: string | null }>(tx, `select slug, author_id, published_at from public.kb_articles where id = $1`, [a.id]);
    });
    expect(a).toMatchObject({ slug: "reinitialiser-le-mot-de-passe-sage", author_id: KARIM });
    expect(a.published_at).not.toBeNull();
  });

  it("refuses writes from requesters", async () => {
    await as(ALICE, (tx) => fails(newArticle(tx, "My own article", "x"), /row-level security/));
    const n = await as(ALICE, async (tx) => (await tx.query(`update public.kb_articles set title = 'Hacked' where id = $1`, [OUTLOOK])).affectedRows);
    expect(n).toBe(0);
  });

  it("keeps counters and authorship server-controlled", async () => {
    await as(KARIM, (tx) => fails(tx.query(`update public.kb_articles set view_count = 9999 where id = $1`, [OUTLOOK]), /permission denied/));
    await as(KARIM, (tx) => fails(tx.query(`update public.kb_articles set author_id = $2 where id = $1`, [OUTLOOK, KARIM]), /permission denied/));
  });

  it("lets only leads archive or restore", async () => {
    await as(KARIM, (tx) => fails(tx.query(`update public.kb_articles set status = 'archived' where id = $1`, [OUTLOOK]), /only a manager/));
    const status = await asMany(async (tx, become) => {
      await become(LEILA);
      await tx.query(`update public.kb_articles set status = 'archived' where id = $1`, [OUTLOOK]);
      await become(KARIM);
      const restore = await attempt(tx, `update public.kb_articles set status = 'published' where id = $1`, [OUTLOOK]);
      return { restore, status: (await one<{ status: string }>(tx, `select status from public.kb_articles where id = $1`, [OUTLOOK])).status };
    });
    expect(status.restore).toMatch(/only a manager/);
    expect(status.status).toBe("archived");
  });

  it("lets only leads manage categories", async () => {
    await as(KARIM, (tx) => fails(tx.query(`insert into public.kb_categories (org_id, name) values ($1, 'Agents')`, [ORG]), /row-level security/));
    const c = await as(LEILA, (tx) => one(tx, `insert into public.kb_categories (org_id, name) values ($1, 'Leads') returning name`, [ORG]));
    expect(c).toEqual({ name: "Leads" });
  });
});

describe("versions", () => {
  it("keeps the previous content on every save of a published article", async () => {
    const v = await as(KARIM, async (tx) => {
      await tx.query(`update public.kb_articles set body = body || ' v2' where id = $1`, [OUTLOOK]);
      await tx.query(`update public.kb_articles set body = body || ' v3' where id = $1`, [OUTLOOK]);
      await tx.query(`update public.kb_articles set audience = 'everyone' where id = $1`, [OUTLOOK]); // no content change
      return (await tx.query<{ version: number; body: string; edited_by: string }>(
        `select version, body, edited_by from public.kb_article_versions where article_id = $1 order by version`, [OUTLOOK])).rows;
    });
    expect(v.map((x) => x.version)).toEqual([1, 2]);
    expect(v[0]!.body.endsWith("v2")).toBe(false);
    expect(v[1]!.body.endsWith(" v2")).toBe(true);
    expect(v[1]!.edited_by).toBe(KARIM);
  });

  it("does not version drafts", async () => {
    const n = await as(KARIM, async (tx) => {
      await tx.query(`update public.kb_articles set body = 'changed' where id = $1`, [DRAFT]);
      return (await tx.query(`select 1 from public.kb_article_versions where article_id = $1`, [DRAFT])).rows.length;
    });
    expect(n).toBe(0);
  });
});

describe("votes and views", () => {
  it("keeps one changeable vote per user and recounts", async () => {
    const r = await as(ALICE, async (tx) => {
      await tx.query(`insert into public.kb_votes (article_id, org_id, helpful) values ($1, $2, false)
        on conflict (article_id, user_id) do update set helpful = excluded.helpful`, [OUTLOOK, ORG]); // Alice already voted yes in the seed
      expect(await attempt(tx, `insert into public.kb_votes (article_id, org_id, helpful) values ($1, $2, true)`, [OUTLOOK, ORG])).toMatch(/duplicate key/);
      return one<{ helpful_yes: number; helpful_no: number }>(tx, `select helpful_yes, helpful_no from public.kb_articles where id = $1`, [OUTLOOK]);
    });
    expect(r).toEqual({ helpful_yes: 0, helpful_no: 1 });
  });

  it("refuses votes on articles the user cannot read", async () => {
    await as(ALICE, (tx) => fails(tx.query(`insert into public.kb_votes (article_id, org_id, helpful) values ($1, $2, true)`, [RUNBOOK, ORG]), /row-level security/));
  });

  it("counts views only of readable articles", async () => {
    const r = await as(ALICE, async (tx) => {
      await tx.query(`select public.kb_record_view($1)`, [OUTLOOK]);
      await tx.query(`select public.kb_record_view($1)`, [RUNBOOK]);
      return (await tx.query<{ id: string; view_count: number }>(`select id, view_count from public.kb_articles where id = any($1)`, [[OUTLOOK, RUNBOOK]])).rows;
    });
    expect(r).toEqual([{ id: OUTLOOK, view_count: 297 }]);
    const runbook = await db.query<{ view_count: number }>(`select view_count from public.kb_articles where id = $1`, [RUNBOOK]);
    expect(runbook.rows[0]!.view_count).toBe(12);
  });
});

describe("search", () => {
  it("ranks a title match above a body match", async () => {
    const r = await as(KARIM, async (tx) => {
      const inTitle = await newArticle(tx, "Zebracorn scanner setup", "How to install the device.");
      const inBody = await newArticle(tx, "Other device setup", "Mentions the zebracorn once in passing.");
      return { inTitle: inTitle.id, inBody: inBody.id, hits: await ids(tx, `select id from public.kb_search($1, 'zebracorn')`, [ORG]) };
    });
    expect(r.hits).toEqual([r.inTitle, r.inBody]);
  });

  it("respects visibility and highlights the match", async () => {
    const staff = await as(KARIM, (tx) => ids(tx, `select id from public.kb_search($1, 'revoke sessions')`, [ORG]));
    expect(staff).toContain(RUNBOOK);
    const requester = await as(ALICE, (tx) => ids(tx, `select id from public.kb_search($1, 'revoke sessions')`, [ORG]));
    expect(requester).not.toContain(RUNBOOK);
    const draft = await as(KARIM, (tx) => ids(tx, `select id from public.kb_search($1, 'credit notes vat', 10, true)`, [ORG]));
    expect(draft).not.toContain(DRAFT);
    const snippet = await as(ALICE, (tx) => one<{ snippet: string }>(tx, `select snippet from public.kb_search($1, 'credential manager')`, [ORG]));
    expect(snippet.snippet).toMatch(/\[\[Credential\]\]/);
  });

  it("finds articles from a free-text problem description", async () => {
    const hits = await as(ALICE, (tx) => ids(tx, `select id from public.kb_search($1, $2, 3, true)`,
      [ORG, "Since this morning Outlook keeps asking me for my password again and again"]));
    expect(hits[0]).toBe(OUTLOOK);
  });
});

describe("deflections", () => {
  it("are insert-only and private to their author", async () => {
    const r = await asMany(async (tx, become) => {
      await become(ALICE);
      await tx.query(`insert into public.kb_deflections (org_id, query, article_ids) values ($1, 'vpn drops', $2)`, [ORG, [OUTLOOK]]);
      const forged = await attempt(tx, `insert into public.kb_deflections (org_id, user_id, query) values ($1, $2, 'x')`, [ORG, KARIM]);
      const updated = await attempt(tx, `update public.kb_deflections set query = 'x'`);
      const deleted = await attempt(tx, `delete from public.kb_deflections`);
      const mine = (await tx.query(`select 1 from public.kb_deflections`)).rows.length;
      await become(KARIM);
      const agent = (await tx.query(`select 1 from public.kb_deflections`)).rows.length;
      await become(LEILA);
      const lead = (await tx.query(`select 1 from public.kb_deflections`)).rows.length;
      return { forged, updated, deleted, mine, agent, lead };
    });
    expect(r).toMatchObject({ mine: 3, agent: 0, lead: 4 });
    for (const e of [r.forged, r.updated, r.deleted]) expect(e).toMatch(/permission denied/);
  });
});

describe("translations", () => {
  it("links a translation to its original, one per language", async () => {
    const r = await as(KARIM, async (tx) => {
      const fr = await one<{ group_id: string; lang: string }>(tx, `insert into public.kb_articles (org_id, title, body, lang, group_id)
        values ($1, 'Changer de téléphone pour la MFA', 'Étapes', 'fr', $2) returning group_id, lang`, [ORG, MFA]);
      const again = await attempt(tx, `insert into public.kb_articles (org_id, title, lang, group_id) values ($1, 'Encore', 'fr', $2)`, [ORG, MFA]);
      const stray = await attempt(tx, `insert into public.kb_articles (org_id, title, lang, group_id) values ($1, 'Orphan', 'fr', gen_random_uuid())`, [ORG]);
      const regroup = await attempt(tx, `update public.kb_articles set group_id = $2 where id = $1`, [OUTLOOK, MFA]);
      return { fr, again, stray, regroup };
    });
    expect(r.fr).toEqual({ group_id: MFA, lang: "fr" });
    expect(r.again).toMatch(/already exists in that language/);
    expect(r.stray).toMatch(/translation source not found/);
    expect(r.regroup).toMatch(/permission denied/);
  });

  it("searches in the reader's language first, one result per article, and falls back to the other language", async () => {
    const fr = await as(ALICE, (tx) => tx.query<{ id: string; lang: string }>(`select id, lang from public.kb_search($1, 'mot de passe oublié', 5, true, 'fr')`, [ORG]));
    expect(fr.rows[0]).toEqual({ id: PASSWORD_FR, lang: "fr" });
    const en = await as(ALICE, (tx) => ids(tx, `select id from public.kb_search($1, 'reset password locked', 5, true, 'en')`, [ORG]));
    expect(en[0]).toBe(PASSWORD);
    expect(en).not.toContain(PASSWORD_FR);
    const only = await as(ALICE, (tx) => tx.query<{ lang: string }>(`select lang from public.kb_search($1, 'printer badge', 5, true, 'fr')`, [ORG]));
    expect(only.rows[0]?.lang).toBe("en");
  });

  it("strips markdown from snippets and highlights meaningful words only", async () => {
    const r = await as(ALICE, (tx) => tx.query<{ snippet: string }>(`select snippet from public.kb_search($1, 'the outlook password', 5, true, 'en')`, [ORG]));
    const all = r.rows.map((x) => x.snippet).join(" ");
    expect(all).toMatch(/\[\[[Oo]utlook\]\]/);
    expect(all).not.toMatch(/\[\[the\]\]/i);
    expect(all).not.toMatch(/\||#|---|\*\*/);
  });
});

describe("feedback and audit", () => {
  it("shows a no-vote comment to its author, the article author and leads only", async () => {
    const seen = await asMany(async (tx, become) => {
      await become(SAMI);
      await tx.query(`insert into public.kb_votes (article_id, org_id, helpful, comment) values ($1, $2, false, 'No screenshot of Credential Manager')`, [OUTLOOK, ORG]);
      const out: Record<string, number> = {};
      for (const [name, uid] of [["sami", SAMI], ["alice", ALICE], ["karim", KARIM], ["leila", LEILA]] as const) {
        await become(uid);
        out[name] = (await tx.query(`select 1 from public.kb_votes where article_id = $1 and comment is not null`, [OUTLOOK])).rows.length;
      }
      return out;
    });
    expect(seen).toEqual({ sami: 1, alice: 0, karim: 1, leila: 1 });
  });

  it("writes publish, archive and restore to the audit log, without the body", async () => {
    const rows = await asMany(async (tx, become) => {
      await become(KARIM);
      await tx.query(`insert into public.kb_articles (org_id, title, status) values ($1, 'Audited article', 'published')`, [ORG]);
      await become(LEILA);
      await tx.query(`update public.kb_articles set status = 'archived' where id = $1`, [OUTLOOK]);
      await tx.query(`update public.kb_articles set status = 'published' where id = $1`, [OUTLOOK]);
      await become(ALICE);
      await tx.query(`select public.kb_record_view($1)`, [OUTLOOK]); // counters are not audit events
      await tx.exec("reset role");
      return (await tx.query<{ action: string; actor_id: string; before: string | null; status: string; body: unknown }>(`select action, actor_id,
        before->>'status' before, after->>'status' status, after->'body' body from public.audit_log
        where entity = 'kb_articles' and actor_id is not null order by id`)).rows;
    });
    expect(rows).toEqual([
      { action: "insert", actor_id: KARIM, before: null, status: "published", body: null },
      { action: "update", actor_id: LEILA, before: "published", status: "archived", body: null },
      { action: "update", actor_id: LEILA, before: "archived", status: "published", body: null },
    ]);
  });
});
