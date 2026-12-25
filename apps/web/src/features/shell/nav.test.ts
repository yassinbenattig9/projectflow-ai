import { describe, expect, it } from "vitest";
import { FEATURES } from "../registry";
import { places, settingsPlace } from "./nav";

const admin = { isStaff: true, isLead: true, role: "admin" }, requester = { isStaff: false, isLead: false, role: "requester" };
const lit = (path: string) => [...places(admin, true), settingsPlace()].filter((p) => p.lit.test(path)).map((p) => p.to);

describe("the sidebar", () => {
  it("has seven places, eight with customers, five for requesters", () => {
    expect(places(admin, false)).toHaveLength(7);
    expect(places(admin, true).at(-1)!.to).toBe("/app/contacts");
    expect(places(requester, true).map((p) => p.to)).toEqual(["/app", "/app/tickets", "/app/board", "/app/projects", "/app/kb"]);
  });
  it("keeps Tasks lit on every task view, and old addresses in their place", () => {
    for (const p of ["/app/board", "/app/work/list", "/app/work/calendar", "/app/work/timeline"]) expect(lit(p)).toEqual(["/app/board"]);
    expect(lit("/app")).toEqual(["/app"]);
    expect(lit("/app/my-work")).toEqual(["/app"]);
    expect(lit("/app/portfolio")).toEqual(["/app/projects"]);
    expect(lit("/app/settings/members")).toEqual(["/app/settings"]);
  });
  it("lights exactly one place for every page a feature lists, except Files (reached with ⌘K)", () => {
    const pages = FEATURES.flatMap((f) => f.nav ?? []).map((n) => n.to).filter((to) => to !== "/app/files");
    expect(pages.filter((p) => lit(p).length !== 1)).toEqual([]);
  });
  it("gives every place its own keys and an icon", () => {
    const all = [...places(admin, true), settingsPlace()];
    expect(new Set(all.map((p) => p.keys)).size).toBe(all.length);
    expect(all.filter((p) => !p.icon)).toEqual([]);
  });
});
