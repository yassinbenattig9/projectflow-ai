import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState, type FormEvent } from "react";
import { Link, Navigate } from "react-router-dom";
import { Arrow, Check, Logo } from "../../components/icons";
import { ErrorNote, PrefsSwitch, Spinner, useToast } from "../../components/ui";
import { getLang, setLang, t, type Lang } from "../../lib/prefs";
import { useSession } from "../../lib/session";
import { supabase } from "../../lib/supabase";
import type { Role } from "../../lib/types";
import { ROLES, asError, roleLabel } from "../admin/kit";
import { JoinByDomain } from "../security/JoinByDomain";
import { useCreationBlocked } from "../workspaces/lib";
import { TEMPLATES, allZones, defaultZone, parseEmails, type Template } from "./lib";

const TEMPLATE_TEXT: Record<Template, { title: () => string; body: () => string }> = {
  it: { title: () => t("Internal IT"), body: () => t("Accounts and access, laptops, email, VPN, software licences and printers. Critical issues answered within 15 minutes.") },
  hr: { title: () => t("HR"), body: () => t("Payroll, leave, arrivals and departures, benefits, employee records and training.") },
  facilities: { title: () => t("Facilities"), body: () => t("Building maintenance, cleaning, moves, badges and keys, meeting rooms and deliveries.") },
  services: { title: () => t("Creative & professional services"), body: () => t("For design, consulting and architecture firms: client projects, CAD/BIM and Adobe licences, shared drives, plotters and site equipment.") },
  generic: { title: () => t("Blank start"), body: () => t("One general category to shape as you go.") },
};
const STEPS = [() => t("Workspace"), () => t("Teammates"), () => t("Done")];
const inviteLink = (token: string) => `${location.origin}/invite/${token}`;

export default function Start() {
  const { session, ready, me, signOut } = useSession();
  const [step, setStep] = useState(0);
  const [orgId, setOrgId] = useState<string | null>(null);
  const blocked = useCreationBlocked(step === 0);

  if (!ready || (session && blocked.isLoading)) return <div className="grid min-h-[100svh] place-items-center text-mute"><Spinner size={18} /></div>;
  if (!session) return <Navigate to="/signup" replace />;

  return (
    <div className="min-h-[100svh] px-6 py-8 md:px-14">
      <div className="flex items-center justify-between gap-3">
        <Link to="/" className="inline-flex w-fit items-center gap-2 text-[16px] font-semibold tracking-[-0.03em]"><Logo size={22} /><span className="max-sm:sr-only">ProjectFlow</span></Link>
        <div className="flex items-center gap-3">
          <PrefsSwitch />
          {step === 0 && (me ? <Link to="/app" className="btn btn-ghost btn-sm min-w-0"><span className="max-w-[40vw] truncate">{t("Back to {name}", { name: me.orgName })}</span></Link>
            : <button type="button" className="btn btn-ghost btn-sm whitespace-nowrap" onClick={() => void signOut()}>{t("Sign out")}</button>)}
        </div>
      </div>
      <main className="mx-auto w-full max-w-[720px] py-12">
        {step === 0 && <JoinByDomain />}
        {step === 0 && blocked.data ? (
          <section>
            <h1 className="animate-rise text-[34px] font-medium leading-[1.08] tracking-[-0.04em]">{t("You can't create a workspace right now")}</h1>
            <p className="mt-2 text-mute first-letter:uppercase">{t(blocked.data)}</p>
          </section>
        ) : <>
        <ol className="mb-8 flex flex-wrap gap-2 text-[13px]" aria-label={t("Setup steps")}>
          {STEPS.map((label, i) => (
            <li key={i} aria-current={i === step ? "step" : undefined}
              className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 ${i === step ? "border-fg text-fg" : "border-line text-mute"}`}>
              {i < step ? <Check size={13} /> : <span className="tabular">{i + 1}</span>} {label()}
            </li>
          ))}
        </ol>
        {step === 0 && <WorkspaceStep onCreated={(id) => { setOrgId(id); setStep(1); }} />}
        {step === 1 && orgId && <InviteStep orgId={orgId} onNext={() => setStep(2)} />}
        {step === 2 && (
          <section>
            <h1 className="animate-rise text-[34px] font-medium leading-[1.08] tracking-[-0.04em]">{t("Your workspace is ready")}</h1>
            <p className="mt-2 text-mute">{t("Your catalogue, SLA policies, knowledge base sections and two example automations are in place. Adjust them any time in Settings.")}</p>
            <Link to="/app" replace className="btn btn-solid mt-8 h-12 w-full sm:w-auto sm:px-8">{t("Go to Home")} <Arrow size={15} /></Link>
          </section>
        )}
        </>}
      </main>
    </div>
  );
}

function WorkspaceStep({ onCreated }: { onCreated: (orgId: string) => void }) {
  const qc = useQueryClient();
  const { switchTo } = useSession();
  const { zone: initialZone, zones } = useMemo(() => defaultZone(allZones()), []);
  const [name, setName] = useState("");
  const [zone, setZone] = useState(initialZone);
  const [lang, setWsLang] = useState<Lang>(getLang());
  const [template, setTemplate] = useState<Template>("it");
  const create = useMutation({
    mutationFn: async () => {
      const { data, error } = await supabase.rpc("create_workspace", { p_name: name.trim(), p_time_zone: zone, p_template: template, p_lang: lang });
      if (error) throw asError(error);
      return data as string;
    },
    onSuccess: (id) => {
      setLang(getLang()); // keep the creator's UI language: members who never chose one start in the workspace language
      switchTo(id); // the app opens on the new workspace
      onCreated(id);
      void qc.invalidateQueries({ queryKey: ["me"] });
      void qc.invalidateQueries({ queryKey: ["workspace-blocked"] });
    },
  });
  const submit = (e: FormEvent) => { e.preventDefault(); create.mutate(); };

  return (
    <section>
      <h1 className="animate-rise text-[34px] font-medium leading-[1.08] tracking-[-0.04em]">{t("Set up your workspace")}</h1>
      <p className="mt-2 text-mute">{t("Joining a colleague's workspace? Open the invite link they sent you instead.")}</p>
      <form onSubmit={submit} className="mt-8 space-y-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="ws-name" className="label">{t("Workspace name")}</label>
            <input id="ws-name" className="field" required minLength={2} maxLength={80} autoComplete="organization" value={name}
              onChange={(e) => setName(e.target.value)} placeholder={t("e.g. Acme IT")} />
          </div>
          <div>
            <label htmlFor="ws-tz" className="label">{t("Time zone")}</label>
            <select id="ws-tz" className="field" value={zone} onChange={(e) => setZone(e.target.value)}>
              {zones.map((z) => <option key={z} value={z}>{z.replace(/_/g, " ")}</option>)}
            </select>
          </div>
        </div>
        <fieldset aria-describedby="ws-lang-hint">
          <legend className="label">{t("Workspace language")}</legend>
          <div className="flex w-fit rounded-full border border-line bg-surface p-0.5">
            {(["en", "fr"] as const).map((l) => (
              <label key={l} className="cursor-pointer rounded-full px-4 py-1.5 text-[13.5px] font-medium text-mute has-[:checked]:bg-ink has-[:checked]:text-on-ink has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-fg/30">
                <input type="radio" name="ws-lang" value={l} checked={lang === l} onChange={() => setWsLang(l)} className="sr-only" />
                {l === "en" ? "English" : "Français"}
              </label>
            ))}
          </div>
          <p id="ws-lang-hint" className="mt-1.5 text-[12.5px] text-mute">{t("Catalogue, knowledge base and automation names are created in this language. You can rename them later, and each person still picks their own interface language.")}</p>
        </fieldset>
        <fieldset>
          <legend className="label">{t("Start from a template")}</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            {TEMPLATES.map((k) => (
              <label key={k} className="flex cursor-pointer gap-3 rounded-xl border border-line bg-surface p-4 transition-colors hover:border-fg/40 has-[:checked]:border-fg has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-fg/30">
                <input type="radio" name="ws-template" value={k} checked={template === k} onChange={() => setTemplate(k)} className="mt-1 accent-current" />
                <span>
                  <span className="block font-medium">{TEMPLATE_TEXT[k].title()}</span>
                  <span className="mt-0.5 block text-[13.5px] text-mute">{TEMPLATE_TEXT[k].body()}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        <ErrorNote error={create.error} />
        <button className="btn btn-solid h-12 w-full sm:w-auto sm:px-8" disabled={create.isPending}>
          {create.isPending ? <Spinner /> : <>{t("Create workspace")} <Arrow size={15} /></>}
        </button>
      </form>
    </section>
  );
}

interface Created { email: string; role: Role; token: string }

function InviteStep({ orgId, onNext }: { orgId: string; onNext: () => void }) {
  const toast = useToast();
  const [text, setText] = useState("");
  const [role, setRole] = useState<Role>("agent");
  const [made, setMade] = useState<Created[]>([]);
  const [failed, setFailed] = useState<string[]>([]);
  const parsed = parseEmails(text);
  const create = useMutation({
    mutationFn: async () => {
      if (parsed.invalid.length) throw new Error(t("These don't look like email addresses: {list}", { list: parsed.invalid.join(", ") }));
      if (!parsed.valid.length) throw new Error(t("Add at least one email address."));
      const ok: Created[] = [], bad: string[] = [];
      for (const email of parsed.valid) { // one at a time: each gets its own token, and one failure doesn't stop the rest
        const { data, error } = await supabase.from("invitations").insert({ org_id: orgId, email, role }).select("email, role, token").single();
        if (error) bad.push(`${email}: ${/invitations_open/.test(error.message) ? t("already has a pending invitation") : asError(error).message}`);
        else ok.push(data as Created);
      }
      return { ok, bad };
    },
    onSuccess: ({ ok, bad }) => { setMade((m) => [...ok, ...m]); setFailed(bad); setText(bad.map((b) => b.split(":")[0]).join("\n")); },
  });
  const copy = async (value: string, done: string) => {
    try { await navigator.clipboard.writeText(value); toast(done); }
    catch { toast(t("Copy failed: select the link and copy it by hand."), "bad"); }
  };
  const submit = (e: FormEvent) => { e.preventDefault(); create.mutate(); };

  return (
    <section>
      <h1 className="animate-rise text-[34px] font-medium leading-[1.08] tracking-[-0.04em]">{t("Invite your teammates")}</h1>
      <p className="mt-2 text-mute">{t("Each person gets a personal link that works once, for 7 days. You can also copy it and send it yourself.")}</p>
      <form onSubmit={submit} className="mt-8 space-y-3">
        <div>
          <label htmlFor="ob-emails" className="label">{t("Email addresses")}</label>
          <textarea id="ob-emails" className="field min-h-[96px] py-2.5" value={text} onChange={(e) => setText(e.target.value)} aria-describedby="ob-emails-hint"
            placeholder={"ana@company.com, sam@company.com"} />
          <p id="ob-emails-hint" className="mt-1.5 text-[12.5px] text-mute">
            {t("Paste one or many, separated by commas or new lines.")} {parsed.valid.length > 0 && t("{n} address(es) ready.", { n: parsed.valid.length })}
          </p>
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <div className="w-[180px]">
            <label htmlFor="ob-role" className="label">{t("Role")}</label>
            <select id="ob-role" className="field" value={role} onChange={(e) => setRole(e.target.value as Role)}>
              {ROLES.map((r) => <option key={r} value={r}>{roleLabel(r)}</option>)}
            </select>
          </div>
          <button className="btn btn-solid h-11" disabled={create.isPending}>{create.isPending ? <Spinner /> : t("Create invite links")}</button>
        </div>
      </form>
      <div className="mt-3 space-y-2">
        <ErrorNote error={create.error} />
        {failed.length > 0 && <ErrorNote error={new Error(t("Not invited: {list}", { list: failed.join("; ") }))} />}
      </div>

      {made.length > 0 && (
        <div className="mt-5">
          <div className="mb-2 flex items-center justify-between gap-3">
            <h2 className="eyebrow">{t("Invite links")}</h2>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => void copy(made.map((i) => `${i.email}: ${inviteLink(i.token)}`).join("\n"), t("All invite links copied"))}>{t("Copy all")}</button>
          </div>
          <ul className="space-y-3">
            {made.map((inv) => (
              <li key={inv.token} className="rounded-xl border border-line bg-fg/[.03] p-4">
                <p className="text-[14px]">{inv.email} · <span className="text-mute">{roleLabel(inv.role)}</span></p>
                <div className="mt-2 flex flex-col gap-2 sm:flex-row">
                  <button type="button" className="btn btn-solid btn-sm !h-9 shrink-0" onClick={() => void copy(inviteLink(inv.token), t("Invite link copied"))}>{t("Copy link")}</button>
                  <input readOnly className="field tabular !h-9 min-w-0 flex-1 text-[13px]" value={inviteLink(inv.token)}
                    aria-label={t("Invite link for {email}", { email: inv.email })} onFocus={(e) => e.target.select()} />
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="mt-8 flex flex-wrap gap-3">
        <button type="button" className={`btn h-12 px-8 ${made.length ? "btn-solid" : "btn-ghost"}`} onClick={onNext}>
          {made.length ? <>{t("Continue")} <Arrow size={15} /></> : t("Skip for now")}
        </button>
      </div>
    </section>
  );
}
