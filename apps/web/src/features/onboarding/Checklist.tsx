import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Check, X } from "../../components/icons";
import { t, usePrefs, type Lang } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { supabase } from "../../lib/supabase";

/** The workspace row: who created it (self-serve workspaces only get the checklist) and its language. */
function useOrg(orgId: string) {
  return useQuery({
    queryKey: ["onboarding", "org", orgId],
    staleTime: Infinity,
    queryFn: async () => {
      const { data, error } = await supabase.from("organizations").select("created_by, default_lang").eq("id", orgId).single();
      if (error) throw error;
      return data as { created_by: string | null; default_lang: Lang };
    },
  });
}

const stored = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };

/** Top-bar hook with no UI: a member who never picked an interface language starts in the workspace's one. */
export function WorkspaceLanguage() {
  const me = useMe();
  const { data } = useOrg(me.orgId);
  const { lang, setLang } = usePrefs();
  useEffect(() => {
    if (data && !stored("pf-lang") && data.default_lang !== lang) setLang(data.default_lang);
  }, [data, lang, setLang]);
  return null;
}

/** Rows a count query returns (0 when the table is missing or hidden: the step then just stays open). */
async function count(q: PromiseLike<{ count: number | null; error: unknown }>) {
  const { count, error } = await q;
  return error ? 0 : count ?? 0;
}
const head = { count: "exact", head: true } as const;

/** First-run checklist on Overview for leads of a self-serve workspace; dismissed per workspace in this browser. */
export function FirstRunChecklist() {
  const me = useMe();
  const key = `pf-checklist-off:${me.orgId}`;
  const [off, setOff] = useState(() => stored(key) === "1");
  const { data: org } = useOrg(me.orgId);
  const show = me.isLead && !off && !!org?.created_by;
  const { data: done } = useQuery({
    queryKey: ["onboarding", "checklist", me.orgId],
    enabled: show,
    queryFn: async () => {
      const o = me.orgId;
      const [members, invites, skills, teams, email, kb, fields] = await Promise.all([
        count(supabase.from("memberships").select("user_id", head).eq("org_id", o)),
        count(supabase.from("invitations").select("id", head).eq("org_id", o)),
        count(supabase.from("user_skills").select("user_id", head).eq("org_id", o)),
        count(supabase.from("team_members").select("user_id", head).eq("org_id", o)),
        count(supabase.from("email_intake_settings").select("org_id", head).eq("org_id", o).eq("enabled", true)),
        count(supabase.from("kb_articles").select("id", head).eq("org_id", o)),
        count(supabase.from("field_defs").select("id", head).eq("org_id", o)),
      ]);
      return { invite: members > 1 || invites > 0, routing: skills > 0 || teams > 0, email: email > 0, kb: kb > 0, field: fields > 0 };
    },
  });
  if (!show || !done) return null;

  const steps = [
    { k: "invite", to: "/app/settings/members", title: t("Invite your team"), hint: t("Send personal invite links to colleagues.") },
    { k: "routing", to: "/app/settings/skills", title: t("Set skills or teams so routing can assign"), hint: t("Tickets go automatically to agents with a matching skill. Until then they wait in the queue and leads assign them by hand.") },
    { k: "email", to: "/app/email", title: t("Set up email intake"), hint: t("Turn emails to your support address into tickets.") },
    { k: "kb", to: "/app/kb/new", title: t("Write a first knowledge base article"), hint: t("Answers people find on their own are tickets you don't get.") },
    { k: "field", to: "/app/fields", title: t("Create a request field"), hint: t("Ask for the details you always need, such as an asset tag or a site.") },
  ] as const;
  const left = steps.filter((s) => !done[s.k]).length;
  if (left === 0) return null;
  const dismiss = () => { try { localStorage.setItem(key, "1"); } catch { /* private mode */ } setOff(true); };

  return (
    <section className="card mb-3 p-5" aria-labelledby="first-run-title">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 id="first-run-title" className="text-[16px] font-medium">{t("Get your workspace ready")}</h2>
          <p className="mt-0.5 text-[13.5px] text-mute">{t("{n} of {total} done", { n: steps.length - left, total: steps.length })}</p>
        </div>
        <button type="button" className="btn btn-ghost btn-sm !px-2" onClick={dismiss} aria-label={t("Hide the setup checklist")} title={t("Hide the setup checklist")}><X size={15} /></button>
      </div>
      <ul className="mt-3">
        {steps.map((s) => (
          <li key={s.k} className="border-t border-line first:border-0">
            <Link to={s.to} className="flex items-start gap-3 py-3 hover:bg-fg/[.02]">
              <span className={`mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full border ${done[s.k] ? "border-ink bg-ink text-on-ink" : "border-line"}`} aria-hidden>
                {done[s.k] && <Check size={12} />}
              </span>
              <span className="min-w-0">
                <span className={`block text-[14.5px] ${done[s.k] ? "text-mute line-through" : ""}`}>{s.title}<span className="sr-only">{done[s.k] ? ` (${t("done")})` : ""}</span></span>
                {!done[s.k] && <span className="block text-[13px] text-mute">{s.hint}</span>}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
