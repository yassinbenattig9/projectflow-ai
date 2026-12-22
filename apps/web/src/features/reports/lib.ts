import { duration } from "../../lib/data";
import { getLang, locale, t } from "../../lib/prefs";
import { addDays, isoDay, parseDay, toCsv } from "../time/lib";

// ─── report kinds and their filters (kept in the URL, saved as-is in a view)
export type ReportKind = "desk" | "agents" | "projects" | "time" | "heatmap";
export const PRESETS = ["7d", "30d", "90d", "mtd", "qtd", "ytd", "custom"] as const;
export type Preset = (typeof PRESETS)[number];
export const FILTER_KEYS = ["preset", "from", "to", "application", "type", "priority", "team", "project", "user"] as const;
export type FilterKey = (typeof FILTER_KEYS)[number];
export type Filters = Partial<Record<FilterKey, string>>;
/** Which dimension filters make sense on each report. */
export const REPORT_FILTERS: Record<ReportKind, FilterKey[]> = {
  desk: ["application", "type", "priority", "team"],
  agents: ["application", "type", "priority", "team"],
  heatmap: ["application", "type", "priority", "team"],
  projects: ["project"],
  time: ["project", "user"],
};

export const presetLabel = (p: Preset) => ({
  "7d": t("Last 7 days"), "30d": t("Last 30 days"), "90d": t("Last 90 days"),
  mtd: t("Month to date"), qtd: t("Quarter to date"), ytd: t("Year to date"), custom: t("Custom range"),
})[p];

const isIso = (s: string | undefined): s is string => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(parseDay(s).getTime());

/** Inclusive day range for a preset (or a valid custom range), ending today. */
export function rangeOf(f: Filters, today = isoDay()): { from: string; to: string } {
  const p = (PRESETS as readonly string[]).includes(f.preset ?? "") ? (f.preset as Preset) : "30d";
  if (p === "custom" && isIso(f.from) && isIso(f.to)) return f.from <= f.to ? { from: f.from, to: f.to } : { from: f.to, to: f.from };
  const d = parseDay(today);
  const start = {
    "7d": addDays(today, -6), "30d": addDays(today, -29), "90d": addDays(today, -89), custom: addDays(today, -29),
    mtd: isoDay(new Date(d.getFullYear(), d.getMonth(), 1)),
    qtd: isoDay(new Date(d.getFullYear(), d.getMonth() - (d.getMonth() % 3), 1)),
    ytd: isoDay(new Date(d.getFullYear(), 0, 1)),
  }[p];
  return { from: start, to: today };
}

/** The equal-length period just before (what the database compares with). */
export function previousRange(from: string, to: string) {
  const days = Math.round((parseDay(to).getTime() - parseDay(from).getTime()) / 86_400_000) + 1;
  return { from: addDays(from, -days), to: addDays(from, -1) };
}

// ─── headline insights
export type Tone = "good" | "bad" | "flat" | "none";
export interface Insight { text: string; tone: Tone }

/** Relative change in percent, or null when there is nothing to compare with. */
export function pctChange(cur: number | null | undefined, prev: number | null | undefined): number | null {
  if (cur == null || prev == null || prev === 0) return null;
  return ((cur - prev) / Math.abs(prev)) * 100;
}

/**
 * One plain sentence comparing a metric with the previous period, e.g. "Resolution time improved 18% vs the previous period".
 * `better` says which direction is good; changes under `steady` percent read as "held steady".
 * For metrics already in percent (SLA met), pass `points` to compare in points instead of relative percent.
 */
export function insight(metric: string, cur: number | null | undefined, prev: number | null | undefined,
  better: "up" | "down" | "none", opts: { steady?: number; points?: boolean } = {}): Insight {
  if (cur == null) return { text: t("No data for {metric} in this period", { metric: metric.toLowerCase() }), tone: "none" };
  const diff = opts.points ? (prev == null ? null : cur - prev) : pctChange(cur, prev);
  if (diff == null) return { text: t("{metric}: no previous period to compare with", { metric }), tone: "none" };
  const steady = opts.steady ?? (opts.points ? 1 : 3);
  if (Math.abs(diff) < steady) return { text: t("{metric} held steady vs the previous period", { metric }), tone: "flat" };
  const n = fmtNum(Math.abs(diff), 0);
  // volumes are neither good nor bad in themselves: just say which way they moved
  if (better === "none") return { text: t(diff > 0 ? "{metric} rose {n}% vs the previous period" : "{metric} fell {n}% vs the previous period", { metric, n }), tone: "flat" };
  const good = (diff > 0) === (better === "up");
  if (opts.points) return { text: t(good ? "{metric} improved {n} points vs the previous period" : "{metric} slipped {n} points vs the previous period", { metric, n }), tone: good ? "good" : "bad" };
  return { text: t(good ? "{metric} improved {n}% vs the previous period" : "{metric} worsened {n}% vs the previous period", { metric, n }), tone: good ? "good" : "bad" };
}

/** Pick the most telling sentence: the largest meaningful move wins, a flat one only when nothing moved. */
export function headline(items: Insight[]): Insight {
  return items.find((i) => i.tone === "bad") ?? items.find((i) => i.tone === "good") ?? items.find((i) => i.tone === "flat") ?? items[0] ?? { text: "", tone: "none" };
}

// ─── formatting in the user's language
export const fmtNum = (n: number | null | undefined, digits = 0) =>
  n == null ? "—" : Number(n).toLocaleString(locale(), { maximumFractionDigits: digits, minimumFractionDigits: 0 });
export const fmtPct = (n: number | null | undefined, digits = 0) =>
  n == null ? "—" : (Number(n) / 100).toLocaleString(locale(), { style: "percent", maximumFractionDigits: digits });
export const fmtMin = (n: number | null | undefined) => duration(n == null ? null : Number(n));
export const fmtHoursNum = (h: number | null | undefined) =>
  h == null ? "—" : `${Number(h).toLocaleString(locale(), { maximumFractionDigits: 1 })}${getLang() === "fr" ? " h" : "h"}`;
export const fmtDays = (d: number | null | undefined) =>
  d == null ? "—" : `${Number(d).toLocaleString(locale(), { maximumFractionDigits: 1 })}${getLang() === "fr" ? " j" : "d"}`;
export const fmtDay = (iso: string, opts: Intl.DateTimeFormatOptions = { day: "numeric", month: "short" }) =>
  parseDay(iso.slice(0, 10)).toLocaleDateString(locale(), opts);
export const fmtDateTime = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString(locale(), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—";

// ─── CSV
export type Cell = string | number | boolean | null;
export function downloadCsv(name: string, rows: Cell[][]) {
  const url = URL.createObjectURL(new Blob(["\uFEFF", toCsv(rows)], { type: "text/csv;charset=utf-8" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: `${name}.csv` });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export const csvName = (report: string, from: string, to: string) => `${report.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}-${from}-to-${to}`;

/** "+12% vs previous" / "−3 pts vs previous" with a tone saying whether that is good. */
export interface Delta { text: string; tone: Tone; dir: "up" | "down" | "flat" }
export function deltaOf(cur: number | null | undefined, prev: number | null | undefined, better: "up" | "down" | "none", points = false): Delta {
  if (cur == null || prev == null) return { text: "", tone: "none", dir: "flat" };
  const diff = points ? Number(cur) - Number(prev) : pctChange(Number(cur), Number(prev));
  if (diff == null) return { text: "", tone: "none", dir: "flat" };
  const n = `${diff > 0 ? "+" : diff < 0 ? "−" : "±"}${fmtNum(Math.abs(diff), points ? 1 : 0)}`;
  const text = points ? t("{n} pts vs previous", { n }) : t("{n}% vs previous", { n });
  if (Math.abs(diff) < (points ? 0.5 : 1)) return { text, tone: "flat", dir: "flat" };
  const dir = diff > 0 ? "up" : "down";
  return { text, dir, tone: better === "none" ? "flat" : (diff > 0) === (better === "up") ? "good" : "bad" };
}
