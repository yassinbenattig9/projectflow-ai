import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { useCatalog, useLive, usePeople } from "../../lib/data";
import { supabase } from "../../lib/supabase";
import { must } from "../admin/kit";
import type { Rule, Vocab } from "./model";

const RULE_COLS = "id, name, enabled, trigger, match, conditions, actions, run_count, last_run_at, created_by, updated_at";

export function useRules(orgId: string) {
  const key = ["automations", orgId];
  useLive("automation_rules", [key], `org_id=eq.${orgId}`);
  return useQuery({
    queryKey: key,
    queryFn: async () => (await must(supabase.from("automation_rules").select(RULE_COLS).eq("org_id", orgId).order("created_at"))) as unknown as Rule[],
  });
}

/** Everything the builder shows by name: people, catalog, teams, projects, labels. */
export function useVocab(orgId: string): { vocab: Vocab; ready: boolean } {
  const people = usePeople(orgId);
  const catalog = useCatalog(orgId);
  const rest = useQuery({
    queryKey: ["automations", "vocab", orgId],
    staleTime: 60_000,
    queryFn: async () => {
      const [teams, projects, labels] = await Promise.all([
        must(supabase.from("teams").select("id, name").eq("org_id", orgId).order("name")),
        must(supabase.from("projects").select("id, title").eq("org_id", orgId).order("title")),
        must(supabase.from("labels").select("id, name").eq("org_id", orgId).order("name")),
      ]);
      return { teams, projects: (projects as { id: string; title: string }[]).map((p) => ({ id: p.id, name: p.title })), labels };
    },
  });
  const vocab = useMemo<Vocab>(() => ({
    people: [...(people.data?.values() ?? [])].map((p) => ({ id: p.id, name: p.full_name, role: p.role })).sort((a, b) => a.name.localeCompare(b.name)),
    apps: catalog.data?.apps ?? [],
    types: catalog.data?.types ?? [],
    teams: (rest.data?.teams as Vocab["teams"]) ?? [],
    projects: rest.data?.projects ?? [],
    labels: (rest.data?.labels as Vocab["labels"]) ?? [],
  }), [people.data, catalog.data, rest.data]);
  return { vocab, ready: !!people.data && !!catalog.data && !!rest.data };
}

export interface Run {
  id: number; rule_id: string | null; rule_name: string; entity_type: "ticket" | "task" | "project"; entity_id: string;
  trigger: string; matched: boolean; actions: import("./model").Outcome[]; error: string | null; created_at: string;
}
export interface RunFilter { rule: string; outcome: "" | "ran" | "skipped" | "problem"; kind: "" | Run["entity_type"] }

export function useRuns(orgId: string, f: RunFilter, limit = 100) {
  const key = ["automations", "runs", orgId, f, limit];
  useLive("automation_runs", [["automations", "runs", orgId]], `org_id=eq.${orgId}`);
  return useQuery({
    queryKey: key,
    queryFn: async () => {
      let q = supabase.from("automation_runs").select("id, rule_id, rule_name, entity_type, entity_id, trigger, matched, actions, error, created_at")
        .eq("org_id", orgId).order("id", { ascending: false }).limit(limit);
      if (f.rule) q = q.eq("rule_id", f.rule);
      if (f.kind) q = q.eq("entity_type", f.kind);
      if (f.outcome === "ran") q = q.eq("matched", true).is("error", null);
      if (f.outcome === "skipped") q = q.eq("matched", false).is("error", null);
      if (f.outcome === "problem") q = q.not("error", "is", null);
      const runs = (await must(q)) as unknown as Run[];
      // names of what each run touched (RLS still applies: hidden rows simply stay unnamed)
      const ids = (k: Run["entity_type"]) => [...new Set(runs.filter((r) => r.entity_type === k).map((r) => r.entity_id))];
      const [tk, ts, ps] = await Promise.all([
        ids("ticket").length ? must(supabase.from("tickets").select("id, number, title").in("id", ids("ticket"))) : [],
        ids("task").length ? must(supabase.from("tasks").select("id, title").in("id", ids("task"))) : [],
        ids("project").length ? must(supabase.from("projects").select("id, title").in("id", ids("project"))) : [],
      ]);
      const names = new Map<string, { ref?: number; title: string }>();
      for (const x of tk as { id: string; number: number; title: string }[]) names.set(x.id, { ref: x.number, title: x.title });
      for (const x of [...(ts as { id: string; title: string }[]), ...(ps as { id: string; title: string }[])]) names.set(x.id, { title: x.title });
      return { runs, names };
    },
  });
}
