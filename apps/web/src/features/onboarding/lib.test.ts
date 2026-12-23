import { describe, expect, it } from "vitest";
import { alreadyRegistered, defaultZone, parseEmails } from "./lib";

describe("defaultZone", () => {
  it("uses the browser's zone when it is listed, and always offers UTC", () => {
    expect(defaultZone(["Europe/Paris"], "Europe/Paris")).toEqual({ zone: "Europe/Paris", zones: ["UTC", "Europe/Paris"] });
    expect(defaultZone(["UTC", "Europe/Paris"], "UTC").zones).toEqual(["UTC", "Europe/Paris"]);
  });
  it("falls back to UTC for an unknown zone", () => {
    expect(defaultZone(["Europe/Paris"], "Mars/Olympus")).toEqual({ zone: "UTC", zones: ["UTC", "Europe/Paris"] });
    expect(defaultZone(["Europe/Paris"], "").zone).toBe("UTC");
  });
  it("trusts the browser when it can't list zones", () => {
    expect(defaultZone([], "Asia/Tokyo")).toEqual({ zone: "Asia/Tokyo", zones: ["Asia/Tokyo", "UTC"] });
  });
});

describe("parseEmails", () => {
  it("splits on commas, semicolons, spaces and lines, lowercases and dedupes", () => {
    expect(parseEmails("a@x.io, B@x.io;c@x.io\nd@x.io  e@x.io\n\na@X.io")).toEqual({ valid: ["a@x.io", "b@x.io", "c@x.io", "d@x.io", "e@x.io"], invalid: [] });
  });
  it("reads addresses copied from a mail client", () => {
    expect(parseEmails("Jo Doe <jo@x.io>, \"Ann B\" <ann@x.io>")).toEqual({ valid: ["jo@x.io", "ann@x.io"], invalid: [] });
  });
  it("reports what isn't an address", () => {
    expect(parseEmails("ok@x.io, nope, @x.io, a@b")).toEqual({ valid: ["ok@x.io"], invalid: ["nope", "@x.io", "a@b"] });
    expect(parseEmails("  \n , ")).toEqual({ valid: [], invalid: [] });
  });
});

describe("alreadyRegistered", () => {
  it("spots an existing account only when Supabase reports it", () => {
    expect(alreadyRegistered({ message: "User already registered" })).toBe(true);
    expect(alreadyRegistered({ message: "x", code: "user_already_exists" })).toBe(true);
  });
  it("never infers it from a success response (no account enumeration)", () => {
    expect(alreadyRegistered(null)).toBe(false);
    expect(alreadyRegistered({ message: "Password should be at least 8 characters" })).toBe(false);
  });
});
