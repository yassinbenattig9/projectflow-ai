import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ENDPOINTS, EVENTS as API_EVENTS, SCOPES, openapi } from "../../../../api/src/lib/openapi";
import { FR } from "../../lib/fr";
import { setLang } from "../../lib/prefs";
import { EVENTS, RESOURCES, deliveryError } from "./text";

vi.mock("../../lib/supabase", () => ({ supabase: {}, api: vi.fn(), errorText: String }));
afterEach(() => setLang("en"));

const spec = JSON.parse(JSON.stringify(openapi("https://api.test")));
/** Every text of the document the page passes through t(). */
const texts = (x: unknown): string[] => (x && typeof x === "object" ? Object.entries(x).flatMap(([k, v]) => ((k === "summary" || k === "description") && typeof v === "string" ? [v] : k === "responses" || k === "info" || k === "securitySchemes" ? [] : texts(v))) : []);

describe("developer pages", () => {
  it("offer the scopes and events the API has", () => {
    expect(RESOURCES.flatMap((r) => (r.write ? [`${r.id}:read`, `${r.id}:write`] : [`${r.id}:read`])).sort()).toEqual([...SCOPES].sort());
    expect(Object.fromEntries(Object.entries(EVENTS).map(([k, f]) => [k, f()]))).toEqual(Object.fromEntries(Object.entries(API_EVENTS).map(([k, e]) => [k, e.summary])));
  });
  it("have French for every text of the API document", () => {
    const all = [...new Set([...texts(spec), ...ENDPOINTS.map((e) => e.tag)])];
    expect(all.length).toBeGreaterThan(40);
    expect(all.filter((x) => !(x in FR))).toEqual([]);
  });
  it("render the reference with every endpoint, its curl command and its fields, in both languages", async () => {
    const { ReferenceBody } = await import("./Reference");
    const { ToastProvider } = await import("../../components/ui");
    const html = () => renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(ToastProvider, null, createElement(ReferenceBody, { spec }))));
    const en = html();
    for (const e of ENDPOINTS) expect(en).toContain(`</span> ${e.path}<`);
    expect(en).toContain("https://api.test/api/v1/tickets?status=assigned,in_progress&amp;limit=10");
    expect(en).toContain("low | normal | high | critical");
    expect(en).not.toMatch(/\[object Object\]|>undefined|>any</);
    setLang("fr");
    expect(html()).toContain("Créer un ticket");
  });
  it("explain a failed delivery in the reader's language", () => {
    setLang("fr");
    expect(deliveryError("The receiver answered 500")).toBe("Le récepteur a répondu 500");
    expect(deliveryError("No answer within 10 seconds")).toBe("Pas de réponse en 10 secondes");
    expect(deliveryError("This address points to a private or reserved network")).toMatch(/réseau privé/);
    expect(deliveryError("unable to verify the first certificate")).toBe("unable to verify the first certificate");
  });
});
