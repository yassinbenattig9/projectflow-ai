import clsx from "clsx";
import { useEffect, useId, useState, type ReactNode } from "react";
import { Bar, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { t, usePrefs } from "../../lib/prefs";
import { Download } from "../time/icons";
import { downloadCsv, fmtNum, type Cell, type Delta, type Insight } from "./lib";

/**
 * Chart colours, selected per theme (validated for colour-blind separation on each surface): three categorical
 * slots, then the recessive chrome. Text never wears a series colour; every chart has a table behind it.
 */
export function useChartTheme() {
  const { theme } = usePrefs();
  return theme === "dark"
    ? { s1: "#338ced", s2: "#e76624", s3: "#00a888", grid: "rgba(255,255,255,.07)", axis: "rgba(255,255,255,.22)", tick: "#9aa6ba", tipBg: "#111b2a", tipLine: "rgba(255,255,255,.14)", tipFg: "#e8ecf2", track: "rgba(255,255,255,.06)" }
    : { s1: "#257de0", s2: "#f47230", s3: "#00b894", grid: "rgba(14,26,43,.07)", axis: "rgba(14,26,43,.22)", tick: "#5b6576", tipBg: "#ffffff", tipLine: "rgba(14,26,43,.12)", tipFg: "#0e1a2b", track: "rgba(14,26,43,.06)" };
}

/** True while the browser prints, so collapsed tables print expanded. */
export function usePrinting() {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const a = () => setOn(true), b = () => setOn(false);
    addEventListener("beforeprint", a); addEventListener("afterprint", b);
    return () => { removeEventListener("beforeprint", a); removeEventListener("afterprint", b); };
  }, []);
  return on;
}

const TONE: Record<Insight["tone"], { glyph: string; cls: string; sr: () => string }> = {
  good: { glyph: "▲", cls: "text-ok", sr: () => t("Better:") },
  bad: { glyph: "▼", cls: "text-bad", sr: () => t("Worse:") },
  flat: { glyph: "→", cls: "text-mute", sr: () => "" },
  none: { glyph: "·", cls: "text-dim", sr: () => "" },
};
/** The plain-language headline: a glyph and a word, never colour alone. */
export function InsightLine({ insight, big }: { insight: Insight; big?: boolean }) {
  if (!insight.text) return null;
  const x = TONE[insight.tone];
  return (
    <p className={clsx("flex items-start gap-2", big ? "text-[17px] font-medium tracking-[-0.01em]" : "text-[13.5px] text-mute")}>
      <span aria-hidden className={clsx("mt-[0.15em] text-[0.8em]", x.cls)}>{x.glyph}</span>
      <span><span className="sr-only">{x.sr()} </span>{insight.text}</span>
    </p>
  );
}

export interface Column { label: string; num?: boolean }
export function DataTable({ columns, rows, caption }: { columns: Column[]; rows: ReactNode[][]; caption?: string }) {
  return (
    <div className="max-h-[420px] overflow-auto rounded-xl border border-line report-table" tabIndex={0} role="region" aria-label={caption ?? t("Data table")}>
      <table className="w-full min-w-max border-collapse text-[13px]">
        {caption && <caption className="sr-only">{caption}</caption>}
        <thead className="sticky top-0 bg-surface">
          <tr>{columns.map((c) => <th key={c.label} scope="col" className={clsx("border-b border-line px-3 py-2 font-medium text-mute", c.num ? "text-right" : "text-left")}>{c.label}</th>)}</tr>
        </thead>
        <tbody>
          {rows.length === 0 && <tr><td colSpan={columns.length} className="px-3 py-6 text-center text-mute">{t("Nothing in this period.")}</td></tr>}
          {rows.map((r, i) => (
            <tr key={i} className="border-b border-line last:border-0">
              {r.map((cell, j) => <td key={j} className={clsx("px-3 py-2", columns[j]?.num && "tabular text-right")}>{cell}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * A report block: title, optional headline, the chart, CSV export and the table behind the chart.
 * `csv` holds plain values (header row first); `table` is what the reader sees.
 */
export function ReportSection({ title, sub, insight, csv, columns, rows, children, className, tableOpen }: {
  title: string; sub?: ReactNode; insight?: Insight; csv?: { name: string; rows: Cell[][] };
  columns?: Column[]; rows?: ReactNode[][]; children?: ReactNode; className?: string; tableOpen?: boolean;
}) {
  const id = useId();
  const printing = usePrinting();
  return (
    <section className={clsx("card report-section min-w-0 p-5", className)} aria-labelledby={id}>
      <header className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id={id} className="text-[16px] font-medium">{title}</h2>
          {sub && <p className="mt-0.5 text-[12.5px] text-mute">{sub}</p>}
          {insight && <div className="mt-2"><InsightLine insight={insight} /></div>}
        </div>
        {csv && (
          <button className="btn btn-quiet btn-sm no-print" onClick={() => downloadCsv(csv.name, csv.rows)} aria-label={t("Export {title} as CSV", { title })}>
            <Download size={14} /> CSV
          </button>
        )}
      </header>
      {children}
      {columns && rows && (tableOpen ? <div className="mt-4"><DataTable columns={columns} rows={rows} caption={title} /></div> : (
        <details className="mt-4 group" open={printing || undefined}>
          <summary className="no-print inline-flex cursor-pointer select-none items-center gap-1.5 rounded-md text-[12.5px] font-medium text-mute hover:text-fg">
            <span aria-hidden className="transition-transform group-open:rotate-90">›</span>{t("Data table")}
          </summary>
          <div className="mt-3"><DataTable columns={columns} rows={rows} caption={title} /></div>
        </details>
      ))}
    </section>
  );
}

/** A number with its change vs the previous period: direction arrow, signed value and "better"/"worse" in words; colour is only a second cue. */
export function Kpi({ label, value, delta, hint }: { label: string; value: string; delta?: Delta; hint?: string }) {
  return (
    <div className="card min-w-0 p-4">
      <p className="truncate text-[12.5px] text-mute">{label}</p>
      <p className="mt-1.5 text-[26px] font-medium leading-none tracking-[-0.03em]">{value}</p>
      {delta && delta.text && (
        <p className={clsx("mt-2 text-[12px]", TONE[delta.tone].cls)}>
          <span aria-hidden>{delta.dir === "up" ? "▲" : delta.dir === "down" ? "▼" : "→"} </span>{delta.text}
          {(delta.tone === "good" || delta.tone === "bad") && <span className="text-dim"> · {delta.tone === "good" ? t("better") : t("worse")}</span>}
        </p>
      )}
      {hint && <p className="mt-1 truncate text-[12px] text-dim">{hint}</p>}
    </div>
  );
}

export interface BarRow { key: string; label: ReactNode; value: number; text: string; sub?: string }
/** Ranked horizontal bars from a zero baseline, every value labelled (one series = one colour). */
export function Bars({ rows, color, max, label }: { rows: BarRow[]; color?: string; max?: number; label: string }) {
  const c = useChartTheme();
  const top = max ?? Math.max(1, ...rows.map((r) => r.value));
  if (!rows.length) return <p className="py-6 text-center text-[13px] text-mute">{t("Nothing in this period.")}</p>;
  return (
    <ul className="space-y-2.5" aria-label={label}>
      {rows.map((r) => (
        <li key={r.key}>
          <div className="mb-1 flex items-baseline justify-between gap-3 text-[13px]">
            <span className="min-w-0 truncate">{r.label}</span>
            <span className="tabular shrink-0 text-mute">{r.text}{r.sub && <span className="ml-1.5 text-dim">{r.sub}</span>}</span>
          </div>
          <div className="h-2 rounded-[4px]" style={{ background: c.track }}>
            <div className="h-full rounded-[4px] print-ink" style={{ width: `${Math.max(0, Math.min(1, r.value / top)) * 100}%`, background: color ?? c.s1 }} />
          </div>
        </li>
      ))}
    </ul>
  );
}

export function Legend({ items }: { items: { name: string; color: string; kind: "line" | "bar" }[] }) {
  return (
    <ul className="mb-3 flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-mute" aria-hidden>
      {items.map((i) => (
        <li key={i.name} className="flex items-center gap-1.5">
          {i.kind === "line" ? <span className="h-0.5 w-3.5 rounded-full" style={{ background: i.color }} /> : <span className="size-2.5 rounded-[2px]" style={{ background: i.color }} />}
          {i.name}
        </li>
      ))}
    </ul>
  );
}

export interface SeriesDef { key: string; name: string; color: string; kind: "line" | "bar"; dashed?: boolean }
/**
 * Time on x, one shared unit on y (never two scales), zero baseline. Lines get a crosshair tooltip listing every series.
 * The legend sits above; the data table below the chart carries the same values for screen readers.
 */
export function TimeChart({ data, series, xFmt, yFmt, yLabel, height = 240, domainMax }: {
  data: Record<string, unknown>[]; series: SeriesDef[]; xFmt: (d: string) => string; yFmt?: (n: number) => string;
  yLabel: string; height?: number; domainMax?: number;
}) {
  const c = useChartTheme();
  return (
    <div>
      <Legend items={series.map((s) => ({ name: s.name, color: s.color, kind: s.kind }))} />
      <p className="mb-1 text-[11px] text-dim" aria-hidden>{yLabel}</p>
      <div style={{ height }} className="report-chart" aria-hidden>
        <ResponsiveContainer>
          <ComposedChart data={data} margin={{ left: 0, right: 8, top: 4, bottom: 0 }} barGap={2} barCategoryGap="22%">
            <CartesianGrid stroke={c.grid} vertical={false} />
            <XAxis dataKey="d" scale="band" tickFormatter={(d: string) => xFmt(d)} tick={{ fill: c.tick, fontSize: 11 }} axisLine={{ stroke: c.axis }} tickLine={false} minTickGap={18} />
            <YAxis domain={[0, domainMax ?? "auto"]} allowDecimals={false} tickFormatter={yFmt ? (n: number) => yFmt(n) : undefined} width={46}
              tick={{ fill: c.tick, fontSize: 11 }} axisLine={false} tickLine={false} />
            <Tooltip cursor={{ stroke: c.axis, strokeWidth: 1, fill: c.track }}
              contentStyle={{ background: c.tipBg, border: `1px solid ${c.tipLine}`, borderRadius: 12, fontSize: 12, color: c.tipFg }}
              labelFormatter={(d) => xFmt(String(d))} formatter={(v) => (typeof v === "number" ? (yFmt ? yFmt(v) : fmtNum(v, 2)) : String(v ?? "—"))} />
            {series.map((s) => s.kind === "bar"
              ? <Bar key={s.key} dataKey={s.key} name={s.name} fill={s.color} radius={[4, 4, 0, 0]} maxBarSize={28} isAnimationActive={false} />
              : <Line key={s.key} dataKey={s.key} name={s.name} stroke={s.color} strokeWidth={2} dot={data.length <= 16 ? { r: 2.5, strokeWidth: 0, fill: s.color } : false} activeDot={{ r: 4, strokeWidth: 2, stroke: c.tipBg }}
                  strokeDasharray={s.dashed ? "5 4" : undefined} connectNulls type="monotone" isAnimationActive={false} />)}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

/** Small segmented control used for "break down by" and similar switches. */
export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: { id: T; label: string }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="no-print flex w-fit max-w-full overflow-x-auto rounded-full border border-line p-0.5" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.id} aria-pressed={value === o.id} onClick={() => onChange(o.id)}
          className={clsx("whitespace-nowrap rounded-full px-3 py-1 text-[12.5px] font-medium", value === o.id ? "bg-ink text-on-ink" : "text-mute hover:text-fg")}>
          {o.label}
        </button>
      ))}
    </div>
  );
}
