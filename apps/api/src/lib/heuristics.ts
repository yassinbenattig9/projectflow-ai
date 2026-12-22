// Deterministic fallbacks used when Claude is unavailable or not configured (spec §10.5: the platform works without AI).

export type Priority = "low" | "normal" | "high" | "critical";
export interface CatalogType { id: string; name: string; application_id: string | null; default_minutes: number }
export interface CatalogApp { id: string; name: string }

const PRIORITY_WORDS: Array<[Priority, RegExp]> = [
  ["critical", /\b(urgent|asap|blocked|blocking|down|outage|cannot work|month[- ]end|payroll|production|tonight)\b/i],
  ["high", /\b(error|fails?|failing|crash(es|ed)?|broken|important|deadline|rejects?)\b/i],
  ["low", /\b(when you can|no rush|request|question|nice to have|access to)\b/i],
];

const normalize = (s: string) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
const words = (s: string) => new Set(normalize(s).split(/[^a-z0-9]+/).filter((w) => w.length > 2));

export function guessPriority(text: string): Priority {
  for (const [p, re] of PRIORITY_WORDS) if (re.test(text)) return p;
  return "normal";
}

// Score each type by word overlap with its own name and its application's name.
export function triageHeuristic(text: string, apps: CatalogApp[], types: CatalogType[]) {
  const w = words(text);
  const appName = new Map(apps.map((a) => [a.id, a.name]));
  let best: { type: CatalogType; score: number } | null = null;
  for (const t of types) {
    const appWords = words(appName.get(t.application_id ?? "") ?? "");
    let score = 0;
    for (const x of words(t.name)) if (w.has(x) || [...w].some((y) => y.startsWith(x.slice(0, 5)))) score += 2;
    for (const x of appWords) if (w.has(x)) score += 3;
    if (!best || score > best.score) best = { type: t, score };
  }
  const firstLine = text.trim().split(/\n|[.!?]/)[0] ?? "";
  return {
    application_id: best && best.score > 0 ? best.type.application_id : null,
    intervention_type_id: best && best.score > 0 ? best.type.id : null,
    priority: guessPriority(text),
    title: firstLine.slice(0, 90).trim() || "New request",
    confidence: best && best.score > 0 ? Math.min(0.6, 0.2 + best.score * 0.08) : 0.1,
  };
}

export function median(values: number[]): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : Math.round((s[m - 1]! + s[m]!) / 2);
}

// Spec §10.6: per-object bounds.
export const BOUNDS = { ticketMinutes: [5, 2400], taskHours: [0.25, 80], projectDays: [1, 730] } as const;
export const clamp = (v: number, [lo, hi]: readonly [number, number]) => Math.min(hi, Math.max(lo, Math.round(v * 100) / 100));

export function clarifyHeuristic(title: string): string[] {
  return [
    `Who are the main users of "${title}", and roughly how many will use it?`,
    "Which existing systems must it integrate with (ERP, SSO, email…)?",
    "What is the single outcome that would make this project a success in 6 months?",
    "Are there hard constraints: deadline, budget, regulatory or data residency?",
  ];
}

export function analysisHeuristic(title: string, description: string) {
  const tasks = [
    ["Discovery workshops and requirements sign-off", 16, "high"],
    ["Data model and architecture design", 16, "high"],
    ["Authentication and roles", 12, "high"],
    [`Core feature: ${title}`, 40, "high"],
    ["Admin screens and settings", 20, "normal"],
    ["Integrations with existing systems", 24, "normal"],
    ["Notifications and emails", 10, "normal"],
    ["Automated tests and QA", 24, "normal"],
    ["User acceptance testing and training", 12, "normal"],
    ["Production deployment and monitoring", 8, "low"],
  ] as const;
  const hours = tasks.reduce((s, t) => s + t[1], 0);
  return {
    summary: description.slice(0, 280) || title,
    modules: [
      { name: "Foundations", description: "Authentication, roles, data model, deployment pipeline" },
      { name: "Core workflows", description: `The main workflows of ${title}` },
      { name: "Administration", description: "Settings, reference data, audit trail" },
      { name: "Integrations", description: "Connections with existing company systems" },
    ],
    risks: [
      { title: "Unclear scope", mitigation: "Freeze the MVP backlog after discovery" },
      { title: "Integration delays", mitigation: "Mock external APIs from week one" },
    ],
    tasks: tasks.map(([t, h, p]) => ({ title: t, estimate_hours: h, priority: p, description: "" })),
    uml: "classDiagram\n  User \"1\" --> \"*\" Request\n  Request --> Status\n  class User{+name\n+role}\n  class Request{+title\n+createdAt}",
    estimated_days: Math.ceil((hours * 1.2) / 6),
    confidence: 0.3,
    source: "fallback" as const,
  };
}
