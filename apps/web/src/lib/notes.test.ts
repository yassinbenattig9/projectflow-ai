import { describe, expect, it } from "vitest";
import { FR } from "./fr";
import { localizeNote } from "./notes";
import { setLang } from "./prefs";

describe("localizeNote", () => {
  it("renders stored English notifications in French, with padded ticket refs", () => {
    setLang("fr");
    expect(localizeNote("TCK-241 is now in progress")).toBe("TCK-0241 est maintenant en cours");
    expect(localizeNote("Project on hold: Warehouse")).toBe("Projet en pause : Warehouse");
    expect(localizeNote("Karim mentioned you on Fix VPN")).toBe("Karim vous a mentionné sur Fix VPN");
    expect(localizeNote("Something unknown")).toBe("Something unknown");
    expect(localizeNote("Your email became TCK-12")).toBe("Votre courriel est devenu le ticket TCK-0012");
    setLang("en");
    expect(localizeNote("Ticket TCK-7 received")).toBe("Ticket TCK-0007 received");
  });
  it("has French for every pattern", async () => {
    const src = (await import("node:fs")).readFileSync(new URL("./notes.ts", import.meta.url), "utf8");
    const list = src.slice(src.indexOf("PATTERNS = ["), src.indexOf("];")).match(/"[^"]+"/g)!.map((s) => s.slice(1, -1));
    expect(list.filter((p) => !FR[p])).toEqual([]);
  });
});
