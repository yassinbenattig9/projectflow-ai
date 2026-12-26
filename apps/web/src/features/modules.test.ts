import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { MODULES } from "./modules";
import { FEATURES } from "./registry";
import { places } from "./shell/nav";

const off = { isStaff: true, isLead: true, role: "admin", modulesOff: MODULES.map((m) => m.key as string) };

it("knows the same modules as Postgres", () => {
  const sql = readFileSync(join(__dirname, "../../../../supabase/migrations/20261225000100_platform.sql"), "utf8").match(/modules_off <@ array\[([^\]]+)\]/)![1]!;
  expect(MODULES.map((m) => `'${m.key}'`).join(", ")).toBe(sql);
});
it("hides everything a switched-off module lists, and keeps the rest", () => {
  for (const f of FEATURES.filter((x) => x.module)) {
    for (const x of [...(f.nav ?? []), ...(f.settings ?? []), ...(f.commands ?? [])]) {
      expect(x.show!(off)).toBe(false);
      expect(x.show!({ ...off, modulesOff: [] })).toBe(true);
    }
  }
  expect(places(off, false).map((p) => p.to)).toEqual(["/app", "/app/tickets", "/app/board", "/app/projects"]);
});
