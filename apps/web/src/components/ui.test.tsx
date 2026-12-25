import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { setLang } from "../lib/prefs";
import { DataState, PageHeader } from "./ui";
setLang("en");

const query = (q: object) => ({ data: undefined as string[] | undefined, isError: false, error: null as unknown, refetch: () => {}, fetchStatus: "idle", ...q });
const show = (q: object) => renderToStaticMarkup(<DataState query={query(q)} empty="ALL CLEAR">{(rows) => <>{`ROWS ${rows.join()}`}</>}</DataState>);

describe("DataState", () => {
  it("says all clear only after a successful empty answer", () => {
    expect(show({ data: [] })).toBe("ALL CLEAR");
    const bad = { isError: true, error: new Error("x") };
    for (const q of [{}, bad, { fetchStatus: "paused" }, { ...bad, data: [] }, { data: [], fetchStatus: "paused" }]) expect(show(q)).not.toContain("ALL CLEAR");
  });
  it("tells loading from failure", () => {
    expect(show({})).toContain('aria-label="Loading"');
    expect(show({ isError: true })).toContain("couldn&#x27;t load");
    expect(show({ fetchStatus: "paused" })).toContain('role="alert"');
  });
  it("keeps older rows when a refresh fails, and says so", () => {
    expect(show({ data: ["a"] })).toBe("ROWS a");
    expect(show({ data: ["a"], isError: true })).toMatch(/out of date.*ROWS a/);
  });
});

describe("PageHeader", () => {
  const h1 = (el: React.ReactElement) => renderToStaticMarkup(el).match(/<h1[^>]*>(.*?)<\/h1>/)?.[1];
  it("shows a page name, not the old slogan", () => {
    expect(h1(<PageHeader eyebrow="Board" title="Work in" accent="flight." />)).toBe("Board");
    expect(h1(<PageHeader title="Past" accent="versions." />)).toBe("Past versions.");
    expect(h1(<PageHeader eyebrow="Service desk" title="Tickets" />)).toBe("Tickets");
  });
});
