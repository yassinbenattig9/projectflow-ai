import { describe, expect, it } from "vitest";
import { applicable, display, fieldEventText, missing, payload, prune, slug, withValue, type FieldDef } from "./data";

const def = (id: string, p: Partial<FieldDef> = {}): FieldDef => ({
  id, org_id: "o", application_id: null, key: id, label: id, label_fr: null, help: null, type: "text", options: [],
  required: false, position: 0, is_active: true, ...p,
});

describe("custom field values", () => {
  const all = [def("a"), def("b", { application_id: "sap", required: true }), def("c", { is_active: false }), def("d", { type: "checkbox", required: true })];

  it("keeps only active fields of the chosen application", () => {
    expect(applicable(all, null).map((d) => d.id)).toEqual(["a", "d"]);
    expect(applicable(all, "sap").map((d) => d.id)).toEqual(["a", "b", "d"]);
  });

  it("drops empty values instead of storing them", () => {
    let v = withValue({}, "a", "  ");
    expect(v).toEqual({});
    v = withValue(v, "a", "x");
    v = withValue(v, "d", false);
    v = withValue(v, "m", []);
    v = withValue(v, "n", Number.NaN);
    expect(v).toEqual({ a: "x" });
  });

  it("prunes fields of another application, keeping the same object when nothing changes", () => {
    const v = { a: "x", b: "y" };
    expect(prune(v, applicable(all, null))).toEqual({ a: "x" });
    expect(prune(v, applicable(all, "sap"))).toBe(v);
  });

  it("sends null for every cleared field so the server deletes it, and lists missing required ones", () => {
    const defs = applicable(all, "sap");
    expect(payload({ a: "x", d: true }, defs)).toEqual({ a: "x", b: null, d: true });
    expect(missing({ a: "x", d: true }, defs).map((d) => d.id)).toEqual(["b"]);
  });

  it("shows option labels, people and local dates", () => {
    const sel = def("s", { type: "multi_select", options: [{ value: "p", label: "Paris" }, { value: "l", label: "Lyon" }] });
    expect(display(sel, ["l", "p"], () => undefined)).toBe("Lyon, Paris");
    expect(display(def("u", { type: "user" }), "id1", (id) => (id === "id1" ? "Alice" : undefined))).toBe("Alice");
    expect(display(def("t", { type: "date" }), "2026-12-31", () => undefined)).toMatch(/31/);
  });

  it("makes keys the database accepts", () => {
    expect(slug("Centre de coût (CC)")).toBe("centre_de_cout_cc");
    expect(slug("2nd site")).toBe("nd_site");
    expect(slug("Asset tag")).toMatch(/^[a-z][a-z0-9_]{0,39}$/);
  });
});

describe("field history line", () => {
  const ev = (p: Record<string, unknown>) => JSON.stringify({ type: "select", label: "Site", label_fr: "Site", ...p });
  it("says what changed, set or cleared", () => {
    expect(fieldEventText(ev({ from: "Paris", to: "Lyon" }))).toBe("changed Site from Paris to Lyon");
    expect(fieldEventText(ev({ from: null, to: "Lyon" }))).toBe("set Site to Lyon");
    expect(fieldEventText(ev({ from: "Paris", to: null }))).toBe("cleared Site");
    expect(fieldEventText(JSON.stringify({ type: "checkbox", label: "Ok", from: null, to: "true" }))).toBe("set Ok to Yes");
    expect(fieldEventText("not json")).toBe("changed a request field");
  });
});
