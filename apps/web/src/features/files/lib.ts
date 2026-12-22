/** Pure helpers for files: what we accept, how objects are named, how sizes read. Mirrors the bucket's rules in the migration. */

export const MAX_BYTES = 25 * 1024 * 1024;
export const BUCKET = "attachments";
export type FileEntity = "ticket" | "task" | "project" | "kb_article" | "comment" | "doc";

/** Extension → MIME type, the bucket's allow-list. Browsers often leave `type` empty for .md, .csv or Office files. */
export const TYPES: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", heic: "image/heic", heif: "image/heif",
  pdf: "application/pdf", txt: "text/plain", log: "text/plain", csv: "text/csv", md: "text/markdown", json: "application/json",
  zip: "application/zip",
  doc: "application/msword", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  odt: "application/vnd.oasis.opendocument.text", ods: "application/vnd.oasis.opendocument.spreadsheet",
  odp: "application/vnd.oasis.opendocument.presentation",
};
const ALLOWED = new Set([...Object.values(TYPES), "application/x-zip-compressed"]);
export const ACCEPT = Object.keys(TYPES).map((x) => `.${x}`).join(",");

const ext = (name: string) => (/\.([a-z0-9]+)$/i.exec(name)?.[1] ?? "").toLowerCase();

/** The MIME type we upload with: the browser's if it is on the list, else the one the extension implies. */
export function mimeOf(file: { name: string; type: string }): string | null {
  if (ALLOWED.has(file.type)) return file.type;
  return TYPES[ext(file.name)] ?? null;
}

export type Problem = "empty" | "too_big" | "type";
export function problemWith(file: { name: string; type: string; size: number }): Problem | null {
  if (file.size === 0) return "empty";
  if (file.size > MAX_BYTES) return "too_big";
  if (!mimeOf(file)) return "type";
  return null;
}

/** A storage-safe version of a file name: ASCII letters, digits, dot, dash and underscore; extension kept; at most 100 chars. */
export function safeName(name: string): string {
  const e = ext(name);
  const base = (e ? name.slice(0, -(e.length + 1)) : name)
    .normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Za-z0-9._-]+/g, "-").replace(/-{2,}/g, "-").replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, 100 - (e ? e.length + 1 : 0)) || "file";
  return e ? `${base}.${e}` : base;
}

/** <org>/<entity>/<entity id>/<uuid>-<safe name>: the layout the storage policies read. */
export const objectPath = (org: string, entity: FileEntity, id: string, name: string, uuid: string = crypto.randomUUID()) =>
  `${org}/${entity}/${id}/${uuid}-${safeName(name)}`;

/** Images every browser can draw; HEIC/HEIF (iPhone photos) get an icon instead of a thumbnail. */
export const previewable = (mime: string) => /^image\/(png|jpeg|gif|webp)$/.test(mime);

export type Kind = "image" | "pdf" | "sheet" | "slides" | "doc" | "archive" | "text";
export function kindOf(mime: string): Kind {
  if (mime.startsWith("image/")) return "image";
  if (mime === "application/pdf") return "pdf";
  if (/spreadsheet|ms-excel|csv/.test(mime)) return "sheet";
  if (/presentation|powerpoint/.test(mime)) return "slides";
  if (/word|opendocument\.text/.test(mime)) return "doc";
  if (/zip/.test(mime)) return "archive";
  return "text";
}
/** MIME patterns for each kind, for filtering lists server-side (PostgREST `like`). */
export const KIND_PATTERNS: Record<Kind, string[]> = {
  image: ["image/*"], pdf: ["application/pdf"], sheet: ["*spreadsheet*", "*ms-excel*", "text/csv"],
  slides: ["*presentation*", "*powerpoint*"], doc: ["*word*", "*opendocument.text*"], archive: ["*zip*"],
  text: ["text/plain", "text/markdown", "application/json"],
};

export function formatBytes(n: number, loc?: string): string {
  const fmt = (x: number, d = 0) => x.toLocaleString(loc, { maximumFractionDigits: d });
  const [b, kb, mb] = loc?.startsWith("fr") ? ["o", "Ko", "Mo"] : ["B", "KB", "MB"];
  if (n < 1024) return `${fmt(n)} ${b}`;
  if (n < 1024 * 1024) return `${fmt(n / 1024)} ${kb}`;
  return `${fmt(n / 1024 / 1024, 1)} ${mb}`;
}
