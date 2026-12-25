import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Avatar, Button, ErrorNote, useToast } from "../../components/ui";
import { t, usePrefs } from "../../lib/prefs";
import { useMe, useSession } from "../../lib/session";
import { supabase } from "../../lib/supabase";
import { AccountZone } from "../lifecycle/AccountZone";
import { NotificationPreferences } from "../notifications/Preferences";
import { usesPassword, useReauth } from "../security/Reauth";
import { useCaptcha } from "../security/captcha";
import { MIN_PASSWORD, authError } from "../security/lib";
import { Section, SaveButton, Swatches, must, roleLabel } from "./kit";

export default function Profile() {
  return (
    <div className="space-y-6">
      <Identity />
      <NotificationPreferences />
      <Appearance />
      <Email />
      <Password />
      <AccountZone />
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

function Email() {
  const user = useSession().session?.user;
  const toast = useToast();
  const [next, setNext] = useState("");
  const [confirmMe, reauth] = useReauth();
  const save = useMutation({
    mutationFn: async () => {
      if (!(await confirmMe())) return;
      const { error } = await supabase.auth.updateUser({ email: next.trim() }, { emailRedirectTo: `${location.origin}/app/settings/profile` });
      if (error) throw authError(error);
      setNext("");
      toast(t("Check both mailboxes to finish"));
    },
  });
  const submit = (e: FormEvent) => { e.preventDefault(); if (next.trim()) save.mutate(); };
  return (
    <Section title={t("Email address")} hint={t("You sign in with it and receive your notifications there.")}>
      <p className="text-[14.5px]"><span className="font-medium break-all">{user?.email}</span></p>
      {user?.new_email && <p className="mt-1 text-[13.5px] text-mute">{t("Waiting for confirmation: open the links we sent to {old} and to {new}.", { old: user.email ?? "", new: user.new_email })}</p>}
      <form onSubmit={submit} className="mt-4 flex flex-wrap items-end gap-3">
        <div className="min-w-0 flex-1 sm:max-w-[360px]">
          <label htmlFor="pf-email" className="label">{t("New email address")}</label>
          <input id="pf-email" className="field" type="email" autoComplete="email" required maxLength={254} value={next} onChange={(e) => setNext(e.target.value)} />
        </div>
        <SaveButton busy={save.isPending} disabled={!next.trim()}>{t("Change email")}</SaveButton>
      </form>
      <div className="mt-3"><ErrorNote error={save.error} /></div>
      {reauth}
    </Section>
  );
}

function Password() {
  const toast = useToast();
  const user = useSession().session?.user;
  const captcha = useCaptcha();
  const email = user?.email ?? "";
  const [current, setCurrent] = useState("");
  const [pw, setPw] = useState("");
  const [again, setAgain] = useState("");
  const [touched, setTouched] = useState(false);
  const mismatch = touched && again.length > 0 && pw !== again;
  const save = useMutation({
    mutationFn: async () => {
      // Auth checks the current password itself, and signs the other devices out
      const { error } = await supabase.auth.updateUser({ password: pw, current_password: current });
      if (error) throw authError(error);
    },
    onSuccess: () => {
      setCurrent(""); setPw(""); setAgain(""); setTouched(false);
      toast(t("Password changed. Your other devices were signed out."));
    },
  });
  const link = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: `${location.origin}/reset-password`, captchaToken: captcha.token });
      captcha.reset();
      if (error) throw authError(error);
      toast(t("We sent a link to {email}", { email }));
    },
  });
  if (!usesPassword(user?.app_metadata.providers)) {
    return (
      <Section title={t("Password")} hint={t("You sign in with Google or Microsoft. A password is optional: we email you a link to choose one.")}>
        <div className="space-y-3">{captcha.widget}<Button variant="ghost" loading={link.isPending} disabled={!captcha.ready} onClick={() => link.mutate()}>{t("Email me the link")}</Button><ErrorNote error={link.error} /></div>
      </Section>
    );
  }
  const submit = (e: FormEvent) => { e.preventDefault(); setTouched(true); if (current && pw === again) save.mutate(); };
  return (
    <Section title={t("Password")} hint={t("At least {n} characters. Changing it signs out your other devices.", { n: MIN_PASSWORD })}>
      <form onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
        <input type="email" autoComplete="username" value={email} readOnly hidden />
        <div className="sm:col-span-2 sm:max-w-[calc(50%-0.5rem)]">
          <label htmlFor="pf-cur" className="label">{t("Current password")}</label>
          <input id="pf-cur" className="field" type="password" autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} />
        </div>
        <div>
          <label htmlFor="pf-pw" className="label">{t("New password")}</label>
          <input id="pf-pw" className="field" type="password" autoComplete="new-password" minLength={MIN_PASSWORD} required value={pw} onChange={(e) => setPw(e.target.value)} />
        </div>
        <div>
          <label htmlFor="pf-pw2" className="label">{t("Repeat new password")}</label>
          <input id="pf-pw2" className="field" type="password" autoComplete="new-password" required value={again}
            onChange={(e) => setAgain(e.target.value)} onBlur={() => setTouched(true)} aria-invalid={mismatch} aria-describedby={mismatch ? "pf-pw-err" : undefined} />
          {mismatch && <p id="pf-pw-err" className="mt-1.5 text-[13px] text-bad">{t("The two passwords don't match yet.")}</p>}
        </div>
        <div className="sm:col-span-2"><ErrorNote error={save.error} /></div>
        <div className="flex justify-end sm:col-span-2"><SaveButton busy={save.isPending}>{t("Change password")}</SaveButton></div>
      </form>
    </Section>
  );
}
