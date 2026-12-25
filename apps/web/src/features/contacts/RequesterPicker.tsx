import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { usePeople } from "../../lib/data";
import { likeText } from "../../lib/lists";
import { t } from "../../lib/prefs";
import { supabase } from "../../lib/supabase";
import { must } from "../admin/kit";
import type { Contact } from "./data";

/** Who a request is for: the person filing it, another member, or a customer without an account (created if new). */
export type OnBehalf = { kind: "me" } | { kind: "member"; id: string } | { kind: "customer"; email: string; name: string };

/** The arguments create_ticket_for() needs, or null for the person's own request. Creates the contact when the address is new. */
export async function resolveRequester(orgId: string, who: OnBehalf): Promise<{ p_requester: string | null; p_contact: string | null } | null> {
  if (who.kind === "me") return null;
  if (who.kind === "member") {
    if (!who.id) throw new Error(t("Choose who this request is for."));
    return { p_requester: who.id, p_contact: null };
  }
  const email = who.email.trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error(t("Enter the customer's email address."));
  await must(supabase.from("contacts").upsert({ org_id: orgId, email, full_name: who.name.trim() }, { onConflict: "org_id,email", ignoreDuplicates: true }));
  const c = await must(supabase.from("contacts").select("id, merged_into, is_blocked").eq("org_id", orgId).eq("email", email).single());
  if (c.is_blocked) throw new Error(t("This customer is blocked. Unblock them on their page first."));
  return { p_requester: null, p_contact: (c.merged_into ?? c.id) as string };
}

export function RequesterPicker({ orgId, value, onChange }: { orgId: string; value: OnBehalf; onChange: (v: OnBehalf) => void }) {
  const { data: people } = usePeople(orgId);
  const members = [...(people?.values() ?? [])].sort((a, b) => a.full_name.localeCompare(b.full_name));
  const typed = value.kind === "customer" ? value.email.trim() : "";
  const [term, setTerm] = useState("");
  useEffect(() => { const h = setTimeout(() => setTerm(typed), 250); return () => clearTimeout(h); }, [typed]);
  const { data: found = [] } = useQuery({
    queryKey: ["contacts", orgId, "pick", term], enabled: term.length >= 2,
    queryFn: () => must(supabase.from("contacts").select("id, email, full_name").eq("org_id", orgId).is("merged_into", null).ilike("search", likeText(term.toLowerCase())).order("email").limit(8)) as Promise<Pick<Contact, "id" | "email" | "full_name">[]>,
  });
  const known = found.find((c) => c.email === typed.toLowerCase());
  const pick = (kind: OnBehalf["kind"]) => onChange(kind === "me" ? { kind } : kind === "member" ? { kind, id: "" } : { kind, email: "", name: "" });
  return (
    <fieldset className="card mb-4 p-6">
      <legend className="sr-only">{t("Who is this request for?")}</legend>
      <p className="label" aria-hidden>{t("Who is this request for?")}</p>
      <div className="flex flex-wrap gap-2">
        {([["me", t("Me")], ["member", t("Someone in the workspace")], ["customer", t("A customer")]] as const).map(([k, label]) => (
          <label key={k} className={`flex cursor-pointer items-center rounded-lg border px-3 py-2 text-[13px] has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-focus ${value.kind === k ? "border-ink bg-ink text-on-ink" : "border-line bg-surface hover:border-line-strong"}`}>
            <input type="radio" name="behalf" className="sr-only" checked={value.kind === k} onChange={() => pick(k)} />{label}
          </label>
        ))}
      </div>
      {value.kind === "member" && (
        <div className="mt-4">
          <label htmlFor="for-member" className="label">{t("Person")}</label>
          <select id="for-member" className="field" value={value.id} onChange={(e) => onChange({ kind: "member", id: e.target.value })}>
            <option value="">{t("Choose a person…")}</option>
            {members.map((p) => <option key={p.id} value={p.id}>{p.full_name}</option>)}
          </select>
        </div>
      )}
      {value.kind === "customer" && (
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="for-email" className="label">{t("Customer's email")}</label>
            <input id="for-email" type="email" className="field" list="for-emails" autoComplete="off" maxLength={254} value={value.email} onChange={(e) => onChange({ ...value, email: e.target.value })} />
            <datalist id="for-emails">{found.map((c) => <option key={c.id} value={c.email}>{c.full_name}</option>)}</datalist>
          </div>
          {known ? <p className="self-end pb-2 text-[13px] text-mute">{t("Existing customer: {name}", { name: known.full_name || known.email })}</p> : (
            <div>
              <label htmlFor="for-name" className="label">{t("Name")} <span className="font-normal text-dim">{t("(optional)")}</span></label>
              <input id="for-name" className="field" maxLength={120} value={value.name} onChange={(e) => onChange({ ...value, name: e.target.value })} />
            </div>
          )}
          <p className="text-[12.5px] text-mute sm:col-span-2">{t("They get an email saying the request was received, and your public replies.")}</p>
        </div>
      )}
    </fieldset>
  );
}
