import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type FormEvent } from "react";
import { Link, Navigate, useNavigate, useParams } from "react-router-dom";
import { Avatar, Empty, ErrorNote, Page, PriorityTag, QueryError, Spinner, useToast } from "../../components/ui";
import { ago, ticketRef } from "../../lib/data";
import { likeText } from "../../lib/lists";
import { t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { supabase } from "../../lib/supabase";
import type { Ticket } from "../../lib/types";
import { Modal, SaveButton, Section, must, useConfirm } from "../admin/kit";
import { useStatuses } from "../tickets/data";
import { StatusChip } from "../tickets/Status";
import { Blocked } from "./Contacts";
import type { Contact } from "./data";

export default function ContactDetail() {
  const { id = "" } = useParams();
  const me = useMe(), nav = useNavigate(), qc = useQueryClient(), toast = useToast();
  const [confirm, dialog] = useConfirm();
  const { data: statuses } = useStatuses(me.orgId);
  const key = ["contacts", me.orgId, "one", id];
  const contact = useQuery({ queryKey: key, enabled: me.isStaff, queryFn: async () => {
    const { data, error } = await supabase.from("contacts").select("*").eq("org_id", me.orgId).eq("id", id).maybeSingle();
    if (error) throw error;
    return data as Contact | null;
  } });
  const tickets = useQuery({ queryKey: [...key, "tickets"], enabled: me.isStaff, queryFn: () =>
    must(supabase.from("tickets").select("*").eq("contact_id", id).order("created_at", { ascending: false }).limit(100)) as Promise<Ticket[]> });
  const links = useQuery({ queryKey: [...key, "links"], enabled: me.isStaff, queryFn: async () => {
    const { count, error } = await supabase.from("contact_links").select("id", { count: "exact", head: true }).eq("contact_id", id).is("revoked_at", null).gt("expires_at", new Date().toISOString());
    if (error) throw error;
    return count ?? 0;
  } });
  const c = contact.data;
  const [name, setName] = useState(""), [company, setCompany] = useState("");
  useEffect(() => { if (c) { setName(c.full_name); setCompany(c.company ?? ""); } }, [c]);
  const [merging, setMerging] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: ["contacts", me.orgId] });
  const save = useMutation({
    mutationFn: async (v: Partial<Contact>) => { await must(supabase.from("contacts").update(v).eq("id", id).select("id").single()); },
    onSuccess: () => { refresh(); toast(t("Saved")); },
  });
  const revoke = useMutation({
    mutationFn: () => must(supabase.rpc("contact_revoke_links", { p_contact: id })),
    onSuccess: () => { refresh(); toast(t("Their links no longer work.")); }, onError: (e) => toast(e.message, "bad"),
  });

  const erase = useMutation({
    mutationFn: () => must(supabase.rpc("erase_contact", { p_contact: id })),
    onSuccess: () => { qc.invalidateQueries(); toast(t("Personal details erased")); nav("/app/contacts", { replace: true }); }, onError: (e) => toast(e.message, "bad"),
  });

  if (!me.isStaff) return <Page><Empty title={t("Only the support team can see customers.")} /></Page>;
  if (contact.isPending) return <Page><div className="space-y-3"><div className="skeleton h-10 w-1/2" /><div className="skeleton h-64" /></div></Page>;
  if (contact.isError) return <Page><QueryError error={contact.error} onRetry={() => contact.refetch()} /></Page>;
  if (!c) return <Page><Empty title={t("This customer doesn't exist or isn't in this workspace.")} action={<Link to="/app/contacts" className="btn btn-ghost">{t("Back to customers")}</Link>} /></Page>;
  if (c.merged_into) return <Navigate to={`/app/contacts/${c.merged_into}`} replace />;
  const label = c.full_name || c.email;

  const block = async () => {
    if (!c.is_blocked && !await confirm({ title: t("Block {name}?", { name: label }), danger: true, action: t("Block"),
      body: t("New requests and replies from {email} are dropped without telling them, their links stop working and they get no more email. Past requests stay here.", { email: c.email }) })) return;
    save.mutate({ is_blocked: !c.is_blocked });
  };
  const submit = (e: FormEvent) => { e.preventDefault(); save.mutate({ full_name: name.trim(), company: company.trim() || null }); };
  return (
    <Page>
      <nav className="mb-4 text-[13px] text-mute" aria-label={t("Breadcrumb")}><Link to="/app/contacts" className="hover:text-fg hover:underline">{t("Customers")}</Link> / {label}</nav>
      <header className="mb-6 flex flex-wrap items-center gap-4">
        <Avatar name={label} size={44} />
        <div className="min-w-0 flex-1 basis-56">
          <h1 className="flex flex-wrap items-center gap-2 text-title">{label}{c.is_blocked && <Blocked />}</h1>
          <a href={`mailto:${c.email}`} className="text-[14px] text-mute [overflow-wrap:anywhere] hover:underline">{c.email}</a>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn btn-ghost" onClick={() => setMerging(true)}>{t("Merge a duplicate")}</button>
          <button type="button" className="btn btn-ghost" onClick={block} disabled={save.isPending}>{c.is_blocked ? t("Unblock") : t("Block")}</button>
        </div>
      </header>
      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <Section title={t("Requests")}>
          {tickets.isPending ? <div className="skeleton h-24" /> : tickets.isError ? <QueryError error={tickets.error} onRetry={() => tickets.refetch()} compact />
            : !tickets.data.length ? <p className="text-[14px] text-mute">{t("No requests yet.")}</p> : (
              <ul className="-mx-2 divide-y divide-line">
                {tickets.data.map((x) => (
                  <li key={x.id}><Link to={`/app/tickets/${x.id}`} className="block rounded-lg px-2 py-3 hover:bg-fg/[.025]">
                    <span className="block truncate text-[14px] font-medium"><span className="mr-2 font-normal text-mute">{ticketRef(x.number)}</span>{x.title}</span>
                    <span className="mt-1.5 flex flex-wrap items-center gap-3 text-[12.5px]"><StatusChip ticket={x} statuses={statuses} /><PriorityTag priority={x.priority} />
                      {x.rating && <span className="text-mute">{t("Rated {n} out of 5", { n: x.rating })}</span>}<span className="ml-auto text-dim">{ago(x.created_at)}</span></span>
                  </Link></li>
                ))}
              </ul>
            )}
        </Section>
        <div className="space-y-5">
          <Section title={t("Details")}>
            <form onSubmit={submit} className="space-y-4">
              <div><label htmlFor="c-name" className="label">{t("Name")}</label><input id="c-name" className="field" maxLength={120} value={name} onChange={(e) => setName(e.target.value)} /></div>
              <div><label htmlFor="c-company" className="label">{t("Company")}</label><input id="c-company" className="field" maxLength={120} value={company} onChange={(e) => setCompany(e.target.value)} /></div>
              <ErrorNote error={save.error} />
              <SaveButton busy={save.isPending} disabled={name.trim() === c.full_name && company.trim() === (c.company ?? "")}>{t("Save")}</SaveButton>
            </form>
          </Section>
          <Section title={t("Portal access")} hint={t("Each email carries a personal link to their requests. It works for 30 days.")}>
            <p className="mb-3 text-[14px]">{t("Working links: {n}", { n: links.data ?? "…" })}</p>
            <button type="button" className="btn btn-ghost" disabled={!links.data || revoke.isPending} onClick={async () => {
              if (await confirm({ title: t("Stop all their links?"), body: t("Links in emails already sent to {email} stop working at once. They can ask for a new one on the portal.", { email: c.email }), action: t("Stop links"), danger: true })) revoke.mutate();
            }}>{revoke.isPending ? <Spinner /> : t("Stop all their links")}</button>
          </Section>
          {me.isLead && !c.email.endsWith("@deleted.invalid") && (
            <Section title={t("Personal data")} hint={t("For when this person asks to be forgotten.")}>
              <button type="button" className="btn btn-ghost" disabled={erase.isPending} onClick={async () => {
                if (await confirm({ title: t("Erase the details of {name}?", { name: label }), action: t("Erase"), danger: true,
                  body: t("Their name, email address, company and links are erased, and they are blocked. Their requests stay without a name, but the text and files they sent are kept: delete those yourself if needed. This can't be undone.") })) erase.mutate();
              }}>{erase.isPending ? <Spinner /> : t("Erase their details")}</button>
            </Section>
          )}
        </div>
      </div>
      <Merge open={merging} keep={c} onClose={() => setMerging(false)} onDone={() => { setMerging(false); refresh(); nav(`/app/contacts/${c.id}`, { replace: true }); }} />
      {dialog}
    </Page>
  );
}

function Merge({ open, keep, onClose, onDone }: { open: boolean; keep: Contact; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [q, setQ] = useState(""), [drop, setDrop] = useState<Contact | null>(null);
  useEffect(() => { if (open) { setQ(""); setDrop(null); } }, [open]);
  const term = q.trim().toLowerCase();
  const { data = [], isFetched } = useQuery({
    queryKey: ["contacts", keep.org_id, "merge", keep.id, term], enabled: open && term.length >= 2,
    queryFn: () => must(supabase.from("contacts").select("*").eq("org_id", keep.org_id).neq("id", keep.id).is("merged_into", null).ilike("search", likeText(term)).order("email").limit(6)) as Promise<Contact[]>,
  });
  const merge = useMutation({
    mutationFn: async () => { await must(supabase.rpc("contact_merge", { p_keep: keep.id, p_drop: drop!.id })); },
    onSuccess: () => { toast(t("Customers merged")); onDone(); },
  });
  return (
    <Modal open={open} onClose={onClose} title={t("Merge a duplicate")} footer={<>
      <button type="button" className="btn btn-ghost" onClick={onClose}>{t("Cancel")}</button>
      <button type="button" className="btn btn-solid" disabled={!drop || merge.isPending} onClick={() => merge.mutate()}>{merge.isPending ? <Spinner /> : t("Merge")}</button>
    </>}>
      <label htmlFor="merge-q" className="label">{t("Find the duplicate")}</label>
      <input id="merge-q" className="field" placeholder={t("Name, email or company")} value={q} onChange={(e) => { setQ(e.target.value); setDrop(null); }} />
      <div className="mt-3 space-y-1.5" role="radiogroup" aria-label={t("Matching customers")}>
        {data.map((c) => (
          <label key={c.id} className="flex cursor-pointer items-center gap-2.5 rounded-lg border border-line px-3 py-2 text-[13.5px] has-[:checked]:border-ink">
            <input type="radio" name="merge" checked={drop?.id === c.id} onChange={() => setDrop(c)} /><span className="min-w-0"><span className="block truncate font-medium">{c.full_name || c.email}</span><span className="block truncate text-mute">{c.email}</span></span>
          </label>
        ))}
        {term.length >= 2 && isFetched && !data.length && <p className="text-[13.5px] text-mute">{t("No customer matches “{q}”", { q: q.trim() })}</p>}
      </div>
      {drop && <p className="mt-3 text-[13.5px] text-mute">{t("Everything from {drop} moves to {keep}. Mail from the old address still reaches the same person. This can't be undone.", { drop: drop.email, keep: keep.email })}</p>}
      <div className="mt-3"><ErrorNote error={merge.error} /></div>
    </Modal>
  );
}
