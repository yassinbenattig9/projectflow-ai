import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button, ErrorNote, Spinner, useToast } from "../../components/ui";
import { t } from "../../lib/prefs";
import { supabase } from "../../lib/supabase";
import { must } from "../admin/kit";
import { CopyButton } from "../developers/Copy";
import { authError, verifiedFactor } from "./lib";

export function CodeField({ id, value, onChange, label }: { id: string; value: string; onChange: (v: string) => void; label?: string }) {
  return (
    <div>
      <label htmlFor={id} className="label">{label ?? t("6-digit code")}</label>
      <input id={id} className="field tabular text-[18px] tracking-[.2em]" inputMode="numeric" autoComplete="one-time-code" required maxLength={7} pattern="\d{3}\s?\d{3}"
        title={t("The 6 digits shown in your authenticator app")} data-autofocus autoFocus value={value} onChange={(e) => onChange(e.target.value.replace(/[^\d ]/g, ""))} />
    </div>
  );
}
export async function verifyCode(code: string) {
  const factor = await verifiedFactor();
  if (!factor) throw new Error(t("Two-step verification is off for this account. Reload the page."));
  const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: factor.id, code: code.replace(/\s/g, "") });
  if (error) throw authError(error);
}

/** The workspaces first: the gate opens on "security", and a person without a loaded workspace would land on /start. */
async function reopen(qc: QueryClient) {
  await qc.invalidateQueries({ queryKey: ["me"] });
  await qc.invalidateQueries({ queryKey: ["security"] });
}

/** Second step of a sign-in: the code of the app or, without the phone, a recovery code (which turns two-step verification off). */
export function TwoFactorStep({ onDone, onCancel }: { onDone?: () => void; onCancel?: () => void }) {
  const qc = useQueryClient(), toast = useToast();
  const [lost, setLost] = useState(false);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      if (lost) {
        const { data, error } = await supabase.rpc("mfa_recover", { p_code: code });
        if (error) throw authError(error);
        if (!data) throw new Error(t("That recovery code isn't right, or it was already replaced."));
        toast(t("Two-step verification is off. Set it up again with your new phone in Settings › Security."));
      } else await verifyCode(code);
      await reopen(qc);
      onDone?.();
    } catch (x) { setError(x as Error); setCode(""); } finally { setBusy(false); }
  };
  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-4">
      {lost ? (
        <div>
          <label htmlFor="tf-lost" className="label">{t("Recovery code")}</label>
          <input id="tf-lost" className="field font-mono" autoComplete="off" autoCapitalize="none" spellCheck={false} required maxLength={40} autoFocus value={code} onChange={(e) => setCode(e.target.value)} placeholder="xxxx-xxxx-xxxx-xxxx" />
          <p className="mt-1.5 text-[13px] text-mute">{t("One of the ten codes you saved. Using it turns two-step verification off and signs out your other devices.")}</p>
        </div>
      ) : <CodeField id="tf-code" value={code} onChange={setCode} />}
      <ErrorNote error={error} />
      <Button type="submit" className="h-12 w-full" loading={busy}>{lost ? t("Use this recovery code") : t("Verify and continue")}</Button>
      <div className="flex flex-wrap justify-between gap-x-4 gap-y-2 text-[13.5px]">
        <button type="button" className="text-mute underline-offset-2 hover:text-fg hover:underline" onClick={() => { setLost(!lost); setCode(""); setError(null); }}>
          {lost ? t("Use my authenticator app") : t("I don't have my phone")}
        </button>
        {onCancel && <button type="button" className="text-mute underline-offset-2 hover:text-fg hover:underline" onClick={onCancel}>{t("Use another account")}</button>}
      </div>
    </form>
  );
}

/** Scan or type the key, confirm with a first code, then keep the recovery codes. */
export function Enrol({ onDone }: { onDone: () => void }) {
  const qc = useQueryClient();
  const [setup, setSetup] = useState<{ id: string; qr: string; secret: string } | null>(null);
  const [code, setCode] = useState("");
  const [codes, setCodes] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const started = useRef(false);
  async function start() {
    setError(null);
    try {
      // an earlier attempt left half way would refuse a second one
      const { data: old, error: e1 } = await supabase.auth.mfa.listFactors();
      if (e1) throw authError(e1);
      for (const f of old.all.filter((x) => x.factor_type === "totp" && x.status === "unverified")) await supabase.auth.mfa.unenroll({ factorId: f.id });
      const { data, error } = await supabase.auth.mfa.enroll({ factorType: "totp", issuer: "ProjectFlow" });
      if (error) throw authError(error);
      setSetup({ id: data.id, qr: data.totp.qr_code, secret: data.totp.secret });
    } catch (x) { setError(x as Error); }
  }
  useEffect(() => { if (!started.current) { started.current = true; void start(); } }, []);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!setup) return;
    setBusy(true); setError(null);
    try {
      const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: setup.id, code: code.replace(/\s/g, "") });
      if (error) throw authError(error);
      setCodes((await must(supabase.rpc("mfa_codes_new"))) as string[]);
    } catch (x) { setError(x as Error); setCode(""); } finally { setBusy(false); }
  };
  if (codes) {
    return <RecoveryCodes codes={codes} onDone={() => void reopen(qc).then(onDone)} />;
  }
  if (!setup) return error ? <div className="space-y-3"><ErrorNote error={error} /><Button variant="ghost" onClick={() => void start()}>{t("Try again")}</Button></div> : <div className="grid place-items-center py-10 text-mute"><Spinner size={18} /></div>;
  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-5">
      <div>
        <p className="text-[14.5px]">{t("1. Scan this with an authenticator app: Google Authenticator, Microsoft Authenticator, 1Password…")}</p>
        {/* always dark on white: cameras read it in both themes */}
        <img src={setup.qr} alt={t("QR code for your authenticator app")} width={184} height={184} className="mt-3 rounded-xl border border-line bg-white p-2" />
        <p className="mt-3 text-[13px] text-mute">{t("Can't scan it? Type this key in the app:")}</p>
        <div className="mt-1 flex flex-wrap items-center gap-2">
          <code className="break-all font-mono text-[13.5px]">{setup.secret.match(/.{1,4}/g)!.join(" ")}</code>
          <CopyButton text={setup.secret} label={t("Copy the key")} />
        </div>
      </div>
      <div className="max-w-[240px]"><CodeField id="tf-first" value={code} onChange={setCode} label={t("2. Enter the code it shows")} /></div>
      <ErrorNote error={error} />
      <Button type="submit" loading={busy}>{t("Turn on two-step verification")}</Button>
    </form>
  );
}

export function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const [saved, setSaved] = useState(false);
  const text = codes.join("\n");
  const download = () => {
    const url = URL.createObjectURL(new Blob([`${t("ProjectFlow recovery codes")}\n\n${text}\n`], { type: "text/plain" }));
    Object.assign(document.createElement("a"), { href: url, download: "projectflow-recovery-codes.txt" }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return (
    <div className="space-y-4">
      <h3 className="text-[16px] font-medium">{t("Save your recovery codes")}</h3>
      <p className="text-[14.5px] text-mute">{t("If you lose your phone, one of these codes lets you back in. Keep them away from it, for example in a password manager. We can't show them again.")}</p>
      <ul className="grid grid-cols-1 gap-x-6 gap-y-1.5 rounded-xl border border-line bg-paper p-4 font-mono text-[14px] sm:grid-cols-2">{codes.map((c) => <li key={c}>{c}</li>)}</ul>
      <div className="flex flex-wrap gap-2">
        <CopyButton text={text} label={t("Copy the codes")} />
        <Button variant="ghost" size="sm" onClick={download}>{t("Download")}</Button>
      </div>
      <label className="flex cursor-pointer items-center gap-2.5 text-[14px]">
        <input type="checkbox" className="size-4 accent-[var(--color-ink)]" checked={saved} onChange={(e) => setSaved(e.target.checked)} />{t("I saved these codes")}
      </label>
      <Button disabled={!saved} onClick={onDone}>{t("Finish")}</Button>
    </div>
  );
}
