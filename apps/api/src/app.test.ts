import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("route registry", () => {
  it("registers every module in src/routes", () => {
    const src = readFileSync(new URL("./app.ts", import.meta.url), "utf8");
    const files = readdirSync(new URL("./routes/", import.meta.url)).filter((f) => f.endsWith(".ts") && !f.includes(".test."));
    for (const f of files) expect(src, f).toContain(`from "./routes/${f.replace(/\.ts$/, ".js")}"`);
  });
});
