import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Avatar, ErrorNote, useToast } from "../../components/ui";
import { t, usePrefs } from "../../lib/prefs";
import { useMe, useSession } from "../../lib/session";
import { supabase } from "../../lib/supabase";
import { Section, SaveButton, Swatches, Toggle, asError, must, roleLabel } from "./kit";
import { groupedFor } from "./notifyTypes";

export default function Profile() {
  return (
    <div className="space-y-6">
      <Identity />
      <Notifications />
      <Appearance />
      <Password />
    </div>
  );
}

function Identity() {
  const me = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState(me.full_name);
  const [title, setTitle] = useState(me.title ?? "");
  const [color, setColor] = useState(me.avatar_color);
  const save = useMutation({
    mutationFn: () => must(supabase.from("profiles").update({ full_name: name.trim(), title: title.trim() || null, avatar_color: color }).eq("id", me.id)),
    onSuccess: () => {
      toast(t("Profile saved"));
      void qc.invalidateQueries({ queryKey: ["me"] });
      void qc.invalidateQueries({ queryKey: ["people", me.orgId] });
    },
  });
  const dirty = name.trim() !== me.full_name || (title.trim() || null) !== me.title || color !== me.avatar_color;
  const submit = (e: FormEvent) => { e.preventDefault(); if (name.trim()) save.mutate(); };

  return (
    <Section title={t("Your profile")} hint={t("How colleagues see you in tickets, on the board and in mentions.")}>
      <form onSubmit={submit} className="grid gap-6 md:grid-cols-[auto_minmax(0,1fr)]">
        <div className="flex items-center gap-4 md:flex-col md:items-start">
          <Avatar name={name || "?"} color={color} size={72} />
          <div className="text-[13px] text-mute md:max-w-[140px]">
            {roleLabel(me.role)} · {me.orgName}
          </div>
        </div>
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="pf-name" className="label">{t("Full name")}</label>
              <input id="pf-name" className="field" required maxLength={80} autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} />
            </div>
            <div>
              <label htmlFor="pf-title" className="label">{t("Job title")}</label>
              <input id="pf-title" className="field" maxLength={80} autoComplete="organization-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder={t("e.g. Payroll lead")} />
            </div>
          </div>
          <div>
            <p className="label" id="pf-color">{t("Avatar colour")}</p>
            <Swatches value={color} onChange={setColor} label={t("Avatar colour")} />
          </div>
          <ErrorNote error={save.error} />
          <div className="flex justify-end"><SaveButton busy={save.isPending} disabled={!dirty || !name.trim()}>{t("Save profile")}</SaveButton></div>
        </div>
      </form>
    </Section>
  );
}

function Notifications() {
  const me = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  const key = ["admin", "prefs", me.id, me.orgId];
  const { data: off = new Set<string>() } = useQuery({
    queryKey: key,
    queryFn: async () => new Set((await must(supabase.from("notification_prefs").select("type, in_app").eq("org_id", me.orgId).eq("user_id", me.id)))
      .filter((p) => !p.in_app).map((p) => p.type)),
  });
  const set = useMutation({
    mutationFn: ({ type, on }: { type: string; on: boolean }) =>
      must(supabase.from("notification_prefs").upsert({ org_id: me.orgId, user_id: me.id, type, in_app: on })),
    onMutate: async ({ type, on }) => {
      await qc.cancelQueries({ queryKey: key });
      const prev = qc.getQueryData<Set<string>>(key);
      const next = new Set(prev); if (on) next.delete(type); else next.add(type);
      qc.setQueryData(key, next);
      return { prev };
    },
    onError: (e, _v, ctx) => { qc.setQueryData(key, ctx?.prev); toast(asError(e).message, "bad"); },
  });

  return (
    <Section title={t("Notifications")} hint={t("Choose what lands in your in-app inbox. Changes apply at once.")}>
      <div className="space-y-5">
        {groupedFor(me).map(([area, types]) => (
          <fieldset key={area}>
            <legend className="eyebrow">{area}</legend>
            <div className="divide-y divide-line">
              {types.map((x) => (
                <Toggle key={x.type} label={x.label()} hint={x.hint()} checked={!off.has(x.type)} onChange={(on) => set.mutate({ type: x.type, on })} />
              ))}
            </div>
          </fieldset>
        ))}
      </div>
    </Section>
  );
}

function Appearance() {
  const { theme, setTheme, lang, setLang } = usePrefs();
  const opt = (on: boolean) => `rounded-full px-3.5 py-1.5 text-[13.5px] font-medium transition-colors ${on ? "bg-ink text-on-ink" : "text-mute hover:text-fg"}`;
  return (
    <Section title={t("Appearance and language")} hint={t("Saved on this device.")}>
      <div className="flex flex-wrap gap-6">
        <div>
          <p className="label">{t("Theme")}</p>
          <div className="inline-flex rounded-full border border-line p-0.5" role="group" aria-label={t("Theme")}>
            <button type="button" className={opt(theme === "light")} aria-pressed={theme === "light"} onClick={() => setTheme("light")}>{t("Light")}</button>
            <button type="button" className={opt(theme === "dark")} aria-pressed={theme === "dark"} onClick={() => setTheme("dark")}>{t("Dark")}</button>
          </div>
        </div>
        <div>
          <p className="label">{t("Language")}</p>
          <div className="inline-flex rounded-full border border-line p-0.5" role="group" aria-label={t("Language")}>
            <button type="button" lang="en" className={opt(lang === "en")} aria-pressed={lang === "en"} onClick={() => setLang("en")}>English</button>
            <button type="button" lang="fr" className={opt(lang === "fr")} aria-pressed={lang === "fr"} onClick={() => setLang("fr")}>Français</button>
          </div>
        </div>
      </div>
    </Section>
  );
}

function Password() {
  const toast = useToast();
  const { session } = useSession();
  const email = session?.user.email ?? "";
  const [current, setCurrent] = useState("");
  const [pw, setPw] = useState("");
  const [again, setAgain] = useState("");
  const [others, setOthers] = useState(true);
  const [touched, setTouched] = useState(false);
  const mismatch = touched && again.length > 0 && pw !== again;
  const save = useMutation({
    mutationFn: async () => {
      // prove it's really you before changing the password
      const check = await supabase.auth.signInWithPassword({ email, password: current });
      if (check.error) throw new Error(t("Your current password isn't right."));
      const { error } = await supabase.auth.updateUser({ password: pw });
      if (error) throw asError(error);
      if (others) { const out = await supabase.auth.signOut({ scope: "others" }); if (out.error) throw asError(out.error); }
    },
    onSuccess: () => {
      setCurrent(""); setPw(""); setAgain(""); setTouched(false);
      toast(others ? t("Password changed. Your other devices were signed out.") : t("Password changed"));
    },
  });
  const submit = (e: FormEvent) => { e.preventDefault(); setTouched(true); if (current && pw.length >= 8 && pw === again) save.mutate(); };
  return (
    <Section title={t("Password")} hint={t("Use at least 8 characters, different from your current one.")}>
      <form onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
        <input type="email" autoComplete="username" value={email} readOnly hidden />
        <div className="sm:col-span-2 sm:max-w-[calc(50%-0.5rem)]">
          <label htmlFor="pf-cur" className="label">{t("Current password")}</label>
          <input id="pf-cur" className="field" type="password" autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} />
        </div>
        <div>
          <label htmlFor="pf-pw" className="label">{t("New password")}</label>
          <input id="pf-pw" className="field" type="password" autoComplete="new-password" minLength={8} required value={pw} onChange={(e) => setPw(e.target.value)} />
        </div>
        <div>
          <label htmlFor="pf-pw2" className="label">{t("Repeat new password")}</label>
          <input id="pf-pw2" className="field" type="password" autoComplete="new-password" minLength={8} required value={again}
            onChange={(e) => setAgain(e.target.value)} onBlur={() => setTouched(true)} aria-invalid={mismatch} aria-describedby={mismatch ? "pf-pw-err" : undefined} />
          {mismatch && <p id="pf-pw-err" className="mt-1.5 text-[13px] text-bad">{t("The two passwords don't match yet.")}</p>}
        </div>
        <label className="flex cursor-pointer items-start gap-2.5 text-[14px] sm:col-span-2">
          <input type="checkbox" className="mt-0.5 size-4 accent-[var(--color-ink)]" checked={others} onChange={(e) => setOthers(e.target.checked)} />
          <span>{t("Sign out other devices")}<span className="block text-[13px] text-mute">{t("Recommended if you think someone else knows your password.")}</span></span>
        </label>
        <div className="sm:col-span-2"><ErrorNote error={save.error} /></div>
        <div className="flex justify-end sm:col-span-2"><SaveButton busy={save.isPending}>{t("Change password")}</SaveButton></div>
      </form>
    </Section>
  );
}
