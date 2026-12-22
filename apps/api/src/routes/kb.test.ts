import { beforeAll, describe, expect, it } from "vitest";

// kb.ts imports lib/ctx, which validates env at import time
let mod: typeof import("./kb");
beforeAll(async () => {
  Object.assign(process.env, { SUPABASE_URL: process.env.SUPABASE_URL ?? "http://localhost:54321", SUPABASE_ANON_KEY: process.env.SUPABASE_ANON_KEY ?? "x", SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY ?? "x" });
  mod = await import("./kb");
});

describe("cleanCitations", () => {
  it("drops markers for sources that were not sent and lists the cited ones", () => {
    expect(mod.cleanCitations("Clear the credential [2]. Restart Outlook [1] [7].", 2)).toEqual({ text: "Clear the credential [2]. Restart Outlook [1].", cited: [1, 2] });
    expect(mod.cleanCitations("No sources here.", 3).cited).toEqual([]);
  });
});

describe("draftFallback", () => {
  it("assembles the ticket and the final staff reply", () => {
    const d = mod.draftFallback({ title: "VPN drops hourly", description: "Drops every hour.\nSince Monday.", application: "VPN & Network" }, "Turn off Wi-Fi power saving.");
    expect(d.title).toBe("VPN drops hourly");
    expect(d.summary).toBe("Drops every hour.");
    expect(d.body).toContain("## Solution\n\nTurn off Wi-Fi power saving.");
    expect(d.tags).toEqual(["vpn & network"]);
  });
});

describe("groundedAnswer", () => {
  it("appends listed sources when the model cited none inline, and strips markdown", () => {
    expect(mod.groundedAnswer("Restart **Outlook** and sign in again.", [1, 9], 3)).toEqual({ text: "Restart Outlook and sign in again. [1]", cited: [1] });
  });
  it("refuses an answer grounded in nothing", () => {
    expect(mod.groundedAnswer("Restart Outlook and sign in again.", [], 3)).toBeNull();
    expect(mod.groundedAnswer("Restart Outlook [4] and sign in again.", [7], 3)).toBeNull();
  });
});

describe("answer cleanup", () => {
  it("normalises stray citation formats and drops dangling punctuation gaps", () => {
    expect(mod.cleanCitations("Plug in the charger [1, 2]. Update the client 【3†source】 [] [^2].", 3))
      .toEqual({ text: "Plug in the charger [1][2]. Update the client [3][2].", cited: [1, 2, 3] });
  });
  it("removes advice to open a ticket or contact support, in English and French", () => {
    const en = mod.groundedAnswer("Turn off Wi-Fi power saving [1]. If it persists, create a request with the category VPN [1]. Sources: [1]", [1], 2);
    expect(en).toEqual({ text: "Turn off Wi-Fi power saving [1].", cited: [1] });
    const fr = mod.groundedAnswer("Branchez le chargeur [2]. Si le problème persiste, créez une demande de support [2].", [2], 2);
    expect(fr).toEqual({ text: "Branchez le chargeur [2].", cited: [2] });
    expect(mod.groundedAnswer("Utilisez un câble Ethernet si possible (source 1). Sources: 1", [1], 2)).toEqual({ text: "Utilisez un câble Ethernet si possible. [1]", cited: [1] });
  });
});
