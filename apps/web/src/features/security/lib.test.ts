import { afterEach, describe, expect, it } from "vitest";
import { setLang } from "../../lib/prefs";
import { authError, isFresh, safeNext } from "./lib";

afterEach(() => setLang("en"));

describe("security helpers", () => {
  it("only goes back to a path of this site", () => {
    expect(safeNext("/app/tickets?x=1")).toBe("/app/tickets?x=1");
    for (const bad of ["https://evil.test", "//evil.test", "/\\evil.test", "javascript:alert(1)", "", null, "/a b", "/a\\b"]) expect(safeNext(bad)).toBeNull();
  });
  it("asks for a code again when the last one is old, and never takes a password for a code", () => {
    const now = 1_000_000_000_000, s = now / 1000;
    expect(isFresh([{ method: "totp", timestamp: s - 60 }], true, now)).toBe(true);
    expect(isFresh([{ method: "totp", timestamp: s - 600 }], true, now)).toBe(false);
    expect(isFresh([{ method: "password", timestamp: s - 60 }], true, now)).toBe(false);
    expect(isFresh([{ method: "password", timestamp: s - 60 }], false, now)).toBe(true);
    expect(isFresh(undefined, false, now)).toBe(false);
  });
  it("says why a password was refused", () => {
    expect(authError({ code: "weak_password", reasons: ["length"], message: "x" }).message).toBe("Use at least 10 characters.");
    expect(authError({ code: "weak_password", reasons: ["pwned"], message: "x" }).message).toMatch(/data leak/);
    setLang("fr");
    expect(authError({ code: "current_password_invalid", message: "x" }).message).toBe("Votre mot de passe actuel n'est pas le bon.");
  });
});
