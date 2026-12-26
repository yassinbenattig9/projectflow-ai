import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Check, X } from "../../components/icons";
import { IconButton, useToast } from "../../components/ui";
import { t, usePrefs, type Lang } from "../../lib/prefs";
import { useMe, useSession } from "../../lib/session";
import { supabase } from "../../lib/supabase";
import { hasModule } from "../modules";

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

/** Which steps of the first ten minutes are done, read from what exists in the workspace. */
function useSteps(orgId: string, enabled: boolean) {
  return useQuery({
    queryKey: ["onboarding", "checklist", orgId],
    enabled,
    refetchOnMount: "always", // coming back from a step shows it done
    queryFn: async () => {
      const has = async (q: PromiseLike<{ data: unknown[] | null; error: unknown }>) => { const { data, error } = await q; if (error) throw error; return !!data?.length; };
      const rows = (table: string, col = "id") => supabase.from(table).select(col).eq("org_id", orgId);
      // every workspace has an address from the start: email is connected once a message came in, or a mailbox is read
      const [members, invites, received, mailbox, portal, imported, ticket] = await Promise.all([
        has(rows("memberships", "user_id").limit(2).range(1, 1)), has(rows("invitations").limit(1)), has(rows("mail_inbound").limit(1)),
        has(rows("email_intake_settings", "org_id").eq("enabled", true)), has(rows("portal_settings", "org_id").eq("enabled", true)), has(rows("imports").neq("status", "undone").limit(1)), has(rows("tickets").limit(1)),
      ]);
      return { invite: members || invites, email: received || mailbox, portal, import: imported, ticket };
    },
  });
}

/** "First 10 minutes" on Home, for the leads of a workspace someone created here. Hidden for good, on every device, by the person who closes it. */
export function FirstRunChecklist() {
  const me = useMe();
  const toast = useToast();
  const { session } = useSession();
  const hidden = (session?.user.user_metadata.setup_hidden as string[] | undefined) ?? [];
  const [off, setOff] = useState(false);
  const { data: org } = useOrg(me.orgId);
  const show = me.isLead && !off && !hidden.includes(me.orgId) && !!org?.created_by;
  const { data: done } = useSteps(me.orgId, show);
  if (!show || !done) return null;

  const steps = ([
    { k: "invite", to: "/app/settings/members", title: t("Invite your team"), hint: t("They receive a link by email, or you copy it for them.") },
    { k: "email", to: "/app/settings/email", title: t("Connect your support email"), hint: t("Forward it to your workspace address: each message becomes a ticket.") },
    ...(me.role === "admin" ? [{ k: "portal", to: "/app/settings/portal", title: t("Turn on the customer portal"), hint: t("A page where customers ask and follow their requests.") } as const] : []),
    { k: "import", to: "/app/settings/import", title: t("Bring your data"), hint: t("From a CSV file, Trello or Jira. You can undo it.") },
    { k: "ticket", to: "/app/tickets/new", title: t("Create a first ticket"), hint: t("See how it is estimated and sent to the right person.") },
  ] as const).filter((s) => hasModule(me, s.k === "email" || s.k === "portal" || s.k === "import" ? s.k : undefined));
  const left = steps.filter((s) => !done[s.k]).length;
  if (left === 0) return null;
  const dismiss = async () => {
    setOff(true);
    const { error } = await supabase.auth.updateUser({ data: { setup_hidden: [...hidden, me.orgId] } });
    if (error) { setOff(false); toast(t("Couldn't hide the checklist. Try again."), "bad"); }
  };

  return (
    <section className="card mb-6 p-4 sm:p-5" aria-labelledby="first-run-title">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 id="first-run-title" className="text-reading font-semibold">{t("Your first 10 minutes")}</h2>
          <p className="text-body text-mute">{t("{n} of {total} done", { n: steps.length - left, total: steps.length })}</p>
        </div>
        <IconButton label={t("Hide the setup checklist")} onClick={() => void dismiss()}><X size={15} /></IconButton>
      </div>
      <ul className="mt-2 grid gap-x-6 lg:grid-cols-2">
        {steps.map((s) => (
          <li key={s.k}>
            <Link to={s.to} className="-mx-2 flex items-start gap-3 rounded-lg px-2 py-2.5 hover:bg-fg/[.03]">
              <span className={`mt-0.5 grid size-5 shrink-0 place-items-center rounded-full border ${done[s.k] ? "border-ink bg-ink text-on-ink" : "border-line-strong"}`} aria-hidden>
                {done[s.k] && <Check size={12} />}
              </span>
              <span className="min-w-0">
                <span className={`block text-body font-medium ${done[s.k] ? "text-mute line-through" : ""}`}>{s.title}{done[s.k] && <span className="sr-only"> ({t("done")})</span>}</span>
                {!done[s.k] && <span className="block text-small text-mute">{s.hint}</span>}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
