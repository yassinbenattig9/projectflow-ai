import { afterEach, describe, expect, it } from "vitest";
import { conflicts, FR } from "./fr";
import { setLang, t } from "./prefs";

/** Disagreements that wait for an edit in another file. Only ever remove lines: a new clash needs one wording, or a context ("Open##verb"). */
const PENDING: Record<string, string[]> = {};

afterEach(() => setLang("en"));

describe("French dictionaries", () => {
  it("agree on every key", () => {
    const fresh = Object.entries(conflicts()).filter(([en, by]) => Object.keys(by).some((name) => !PENDING[en]?.includes(name)));
    expect(Object.fromEntries(fresh)).toEqual({});
  });
  it("detects a disagreement, and only that", () => {
    expect(conflicts([["core", { Open: "Ouverts", Save: "Enregistrer" }], ["x", { Open: "Ouvrir", Save: "Enregistrer" }]])).toEqual({ Open: { core: "Ouverts", x: "Ouvrir" } });
  });
  it("lets no feature override a core word", () => expect(FR["Open"]).toBe("Ouverts"));
});

describe("t with a context", () => {
  it("never shows the context", () => {
    expect(t("Open##verb")).toBe("Open");
    setLang("fr");
    expect(t("Open##verb")).toBe("Ouvrir");
    expect(t("Open##nowhere")).toBe("Ouverts");
    expect(t("Unknown##x")).toBe("Unknown");
  });
});
