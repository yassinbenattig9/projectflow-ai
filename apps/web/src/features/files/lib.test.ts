import { describe, expect, it } from "vitest";
import { MAX_BYTES, formatBytes, kindOf, mimeOf, objectPath, previewable, problemWith, safeName } from "./lib";

describe("files lib", () => {
  it("validates size and type, inferring the type from the extension", () => {
    expect(problemWith({ name: "a.pdf", type: "application/pdf", size: 10 })).toBeNull();
    expect(problemWith({ name: "notes.md", type: "", size: 10 })).toBeNull();
    expect(problemWith({ name: "a.pdf", type: "application/pdf", size: 0 })).toBe("empty");
    expect(problemWith({ name: "a.pdf", type: "application/pdf", size: MAX_BYTES + 1 })).toBe("too_big");
    expect(problemWith({ name: "run.exe", type: "application/x-msdownload", size: 10 })).toBe("type");
    expect(problemWith({ name: "logo.svg", type: "image/svg+xml", size: 10 })).toBe("type");
    expect(mimeOf({ name: "Budget.XLSX", type: "" })).toBe("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  });

  it("makes storage-safe names and paths the policies can read", () => {
    expect(safeName("Facture été 2026 (final).PDF")).toBe("Facture-ete-2026-final.pdf");
    expect(safeName("../../etc/passwd")).toBe("etc-passwd");
    expect(safeName("日本.png")).toBe("file.png");
    expect(safeName(`${"x".repeat(300)}.txt`)).toHaveLength(100);
    expect(objectPath("org", "ticket", "t1", "a b.txt", "u")).toBe("org/ticket/t1/u-a-b.txt");
  });

  it("groups types and formats sizes", () => {
    expect(kindOf("image/png")).toBe("image");
    expect(problemWith({ name: "IMG_0042.HEIC", type: "", size: 10 })).toBeNull();
    expect(previewable("image/heic")).toBe(false);
    expect(previewable("image/webp")).toBe(true);
    expect(kindOf("text/csv")).toBe("sheet");
    expect(kindOf("application/vnd.openxmlformats-officedocument.wordprocessingml.document")).toBe("doc");
    expect(formatBytes(512, "en")).toBe("512 B");
    expect(formatBytes(2048, "en")).toBe("2 KB");
    expect(formatBytes(5.25 * 1024 * 1024, "en")).toBe("5.3 MB");
  });
});
