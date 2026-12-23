import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FEATURES } from "./registry";

describe("feature registry", () => {
  it("discovers every feature folder that has an index.tsx", () => {
    const folders = readdirSync(__dirname, { withFileTypes: true })
      .filter((d) => d.isDirectory() && existsSync(join(__dirname, d.name, "index.tsx")));
    expect(folders.length).toBeGreaterThan(0);
    expect(FEATURES).toHaveLength(folders.length);
    for (const f of FEATURES) expect(f).toBeTypeOf("object");
  });
});
