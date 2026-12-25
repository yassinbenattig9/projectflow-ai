import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { TABLES, csvRows, exportWorkspace } from "./export";
import { crc32 } from "./zip";

describe("workspace export", () => {
  it("asks for the tables the database serves", () => {
    const sql = readFileSync(new URL("../../../../../supabase/migrations/20261224000340_lifecycle.sql", import.meta.url), "utf8");
    const served = [...sql.match(/array\[('organizations'[^\]]+)\]/)![1]!.matchAll(/'(\w+)'/g)].map((m) => m[1]!);
    expect([...TABLES].sort()).toEqual(served.sort());
  });
  it("follows every page and writes valid JSON, CSV and ZIP records", async () => {
    const asked: (string | null)[] = [];
    const blob = await exportWorkspace(async (t, after) => {
      if (t === "memberships") return { rows: [{ user_id: "u1", full_name: "Ana" }], next: null };
      asked.push(after);
      return after ? { rows: [{ id: 2, assignee_id: null, title: "é" }], next: null } : { rows: [{ id: 1, assignee_id: "u1", title: "=1+1" }], next: "1" };
    }, async () => [], () => {}, ["memberships", "tickets"]);
    expect(asked).toEqual([null, "1"]);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const text = new TextDecoder().decode(bytes);
    expect(text).toContain('[\n{"id":1,"assignee_id":"u1","title":"=1+1"},\n{"id":2,"assignee_id":null,"title":"é"}\n]\n');
    expect(text).toContain("id,assignee_id,assignee_name,title\r\n1,u1,Ana,'=1+1\r\n2,,,é\r\n");
    const end = new DataView(bytes.buffer, bytes.length - 22);
    expect([end.getUint32(0, true), end.getUint16(10, true)]).toEqual([0x06054b50, 4]);
    expect(new DataView(bytes.buffer).getUint32(end.getUint32(16, true), true)).toBe(0x02014b50);
  });
  it("neutralises spreadsheet formulas and checks out against the CRC-32 reference value", () => {
    expect(csvRows([{ a: "@SUM(A1)", b: { x: 1 } }], new Map(), false)).toBe("'@SUM(A1),\"{\"\"x\"\":1}\"\r\n");
    expect(crc32(new TextEncoder().encode("6789"), crc32(new TextEncoder().encode("12345")))).toBe(0xcbf43926);
  });
});
