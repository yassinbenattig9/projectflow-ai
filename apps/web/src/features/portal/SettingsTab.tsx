import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { ErrorNote, QueryError, useToast } from "../../components/ui";
import { t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { supabase } from "../../lib/supabase";
import { SaveButton, Section, Toggle, must } from "../admin/kit";
import { defLabel, useFieldDefs } from "../fields/data";

interface Settings { enabled: boolean; slug: string; accent: string; logo: string | null; welcome: string; welcome_fr: string; field_ids: string[]; widget_domains: string[] }
const slugify = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40).replace(/-$/, "");

/** Redraws the picture small, as PNG: keeps the row light and drops whatever else the file held. */
async function shrink(file: File): Promise<string> {
  const img = await createImageBitmap(file).catch(() => { throw new Error(t("This picture can't be read. Use a PNG or JPEG file.")); });
  for (const max of [320, 200, 120]) {
    const k = Math.min(1, max / Math.max(img.width, img.height));
    const c = Object.assign(document.createElement("canvas"), { width: Math.max(1, Math.round(img.width * k)), height: Math.max(1, Math.round(img.height * k)) });
    c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
    const url = c.toDataURL("image/png");
    if (url.length <= 150_000) return url;
  }
  throw new Error(t("This picture is too detailed for a logo. Use a simpler one."));
}

export default function PortalSettings() {
  const me = useMe(), qc = useQueryClient(), toast = useToast();
  const key = ["portal-settings", me.orgId];
  const q = useQuery({ queryKey: key, queryFn: async () => {
    const { data, error } = await supabase.from("portal_settings").select("*").eq("org_id", me.orgId).maybeSingle();
    if (error) throw error;
    return data as Settings | null;
  } });
  const { data: defs = [] } = useFieldDefs(me.orgId);
  const [s, setS] = useState<Settings | null>(null), [sites, setSites] = useState(""), [logoError, setLogoError] = useState<Error | null>(null);
  const code = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (q.data === undefined) return;
    setS(q.data ?? { enabled: false, slug: slugify(me.orgName), accent: "#0e1a2b", logo: null, welcome: "", welcome_fr: "", field_ids: [], widget_domains: [] });
    setSites(q.data?.widget_domains.join("\n") ?? "");
  }, [q.data, me.orgName]);
  const save = useMutation({
    mutationFn: async () => {
      const { enabled, slug, accent, logo, welcome, welcome_fr, field_ids } = s!;
      const row = { enabled, slug: slug.trim(), accent, logo, welcome: welcome.trim(), welcome_fr: welcome_fr.trim(), field_ids,
        widget_domains: [...new Set(sites.split(/[\s,]+/).map((x) => x.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "")).filter(Boolean))] };
      const { error } = await (q.data ? supabase.from("portal_settings").update(row).eq("org_id", me.orgId) : supabase.from("portal_settings").insert({ ...row, org_id: me.orgId }));
      if (error?.code === "23505") throw new Error(t("This address is taken. Choose another one."));
      if (error?.code === "23514") throw new Error(t("Use 3 to 40 lowercase letters, digits and dashes for the address."));
      await must(Promise.resolve({ data: true, error }));
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: key }); toast(t("Saved")); },
  });
  if (q.isError) return <QueryError error={q.error} onRetry={() => q.refetch()} />;
  if (!s) return <div className="skeleton h-72" />;
  const set = (v: Partial<Settings>) => setS({ ...s, ...v });
  const url = `${window.location.origin}/p/${q.data?.slug ?? s.slug}`;
  const snippet = `<script src="${window.location.origin}/widget.js" data-portal="${q.data?.slug ?? s.slug}" data-color="${s.accent}" async></script>`;
  const usable = defs.filter((d) => d.is_active && !d.application_id && d.type !== "user");
  const submit = (e: FormEvent) => { e.preventDefault(); save.mutate(); };
  return (
    <form onSubmit={submit} className="space-y-5">
      <Section title={t("Customer portal")} hint={t("A public page where people without an account search your public articles and send you requests.")}>
        <Toggle checked={s.enabled} onChange={(enabled) => set({ enabled })} label={t("Portal is open to the public")} hint={t("Off: the page, the widget and all customer links stop working.")} />
        <div className="mt-4"><label htmlFor="ps-slug" className="label">{t("Address")}</label>
          <div className="flex flex-wrap items-center gap-2"><span className="text-[13.5px] text-mute">{window.location.origin}/p/</span><input id="ps-slug" className="field max-w-[260px]" required minLength={3} maxLength={40} value={s.slug} onChange={(e) => set({ slug: e.target.value.toLowerCase() })} /></div>
          {q.data && s.slug !== q.data.slug && <p className="mt-1.5 text-[13px] text-warn">{t("Links already sent by email and widgets already installed use the old address and will stop working.")}</p>}
          {q.data?.enabled && <a href={url} target="_blank" rel="noopener" className="mt-2 inline-block text-[13.5px] underline underline-offset-2">{t("Open the portal")}<span className="sr-only"> {t("(opens in a new tab)")}</span></a>}</div>
      </Section>
      <Section title={t("Look and welcome")}>
        <div className="grid gap-5 sm:grid-cols-2">
          <div><label htmlFor="ps-color" className="label">{t("Colour")}</label><input id="ps-color" type="color" className="h-11 w-20 cursor-pointer rounded-lg border border-field-line bg-surface p-1" value={s.accent} onChange={(e) => set({ accent: e.target.value })} /></div>
          <div><label htmlFor="ps-logo" className="label">{t("Logo")}</label>
            {s.logo && <div className="mb-2 flex items-center gap-3"><img src={s.logo} alt={t("Current logo")} className="h-9 max-w-[160px] object-contain" /><button type="button" className="btn btn-quiet btn-sm" onClick={() => set({ logo: null })}>{t("Remove")}</button></div>}
            <input id="ps-logo" type="file" accept="image/png,image/jpeg,image/webp" className="block w-full text-[13px] text-mute" onChange={async (e) => { const f = e.target.files?.[0]; e.target.value = ""; if (!f) return; setLogoError(null); try { set({ logo: await shrink(f) }); } catch (x) { setLogoError(x as Error); } }} />
            <ErrorNote error={logoError} /></div>
          {([["welcome", t("Welcome text in English")], ["welcome_fr", t("Welcome text in French")]] as const).map(([k, label]) => (
            <div key={k}><label htmlFor={`ps-${k}`} className="label">{label}</label><textarea id={`ps-${k}`} className="field min-h-[80px] resize-y" maxLength={500} value={s[k]} onChange={(e) => set({ [k]: e.target.value })} /></div>
          ))}
        </div>
      </Section>
      <Section title={t("What the form asks")} hint={t("Email, subject and message are always there. Add any of your request fields.")}>
        {!usable.length ? <p className="text-[14px] text-mute">{t("No request field fits the portal yet.")} <Link to="/app/fields" className="underline underline-offset-2">{t("Request fields")}</Link></p> : (
          <div className="space-y-2">{usable.map((d) => <label key={d.id} className="flex items-center gap-2.5 text-[14px]"><input type="checkbox" checked={s.field_ids.includes(d.id)} onChange={(e) => set({ field_ids: e.target.checked ? [...s.field_ids, d.id] : s.field_ids.filter((x) => x !== d.id) })} />{defLabel(d)}{d.required && <span className="text-mute">{t("(required)")}</span>}</label>)}</div>
        )}
      </Section>
      <Section title={t("Website widget")} hint={t("A help button on your own site that opens the same form.")}>
        <label htmlFor="ps-sites" className="label">{t("Sites allowed to show it")}</label>
        <textarea id="ps-sites" className="field min-h-[72px] resize-y" placeholder={"www.example.com"} value={sites} onChange={(e) => setSites(e.target.value)} aria-describedby="ps-sites-h" />
        <p id="ps-sites-h" className="mt-1 text-[12.5px] text-mute">{t("One site per line. It stays hidden everywhere else. Use *.example.com for all subdomains.")}</p>
        {!!q.data?.widget_domains.length && q.data.enabled && (
          <div className="mt-4"><label htmlFor="ps-code" className="label">{t("Paste this before </body> on your site")}</label>
            <textarea id="ps-code" ref={code} readOnly rows={3} className="field font-mono text-[12.5px]" value={snippet} onFocus={(e) => e.target.select()} />
            <button type="button" className="btn btn-ghost mt-2" onClick={() => navigator.clipboard.writeText(snippet).then(() => toast(t("Copied")), () => code.current?.focus())}>{t("Copy the code")}</button></div>
        )}
      </Section>
      <ErrorNote error={save.error} />
      <SaveButton busy={save.isPending}>{t("Save")}</SaveButton>
    </form>
  );
}
