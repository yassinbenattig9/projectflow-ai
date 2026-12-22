import { beforeAll, describe, expect, it } from "vitest";
import { KARIM, ORG, as, asRole, bootDb, fails } from "./test/db";

beforeAll(bootDb, 120_000);

describe("storage orphan cleanup", () => {
  it("lists only day-old attachment objects with no attachment row, and only to the service role", async () => {
    await asRole("service_role", null, async (tx) => {
      await tx.query(`insert into storage.objects (bucket_id, name, created_at) values
        ('attachments', $1 || '/ticket/00000000-0000-4000-a000-0000000000aa/old-orphan.txt', now() - interval '2 days'),
        ('attachments', $1 || '/ticket/00000000-0000-4000-a000-0000000000aa/fresh.txt', now()),
        ('avatars', $1 || '/x/old-other-bucket.txt', now() - interval '2 days')`, [ORG]);
      const { rows } = await tx.query<{ name: string }>("select name from public.storage_orphans(100)");
      expect(rows.map((r) => r.name.split("/").pop())).toEqual(["old-orphan.txt"]);
    });
    await as(KARIM, (tx) => fails(tx.query("select public.storage_orphans(10)"), /permission denied/));
  });
});

describe("table privileges", () => {
  it("gives client roles no TRUNCATE, which would skip RLS", async () => {
    const { rows } = await asRole("service_role", null, (tx) => tx.query(`select table_name from information_schema.role_table_grants
      where table_schema = 'public' and privilege_type = 'TRUNCATE' and grantee in ('anon', 'authenticated')`));
    expect(rows).toEqual([]);
  });
});
