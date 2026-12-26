import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Check } from "../../components/icons";
import { CustomFieldsForm, type CustomFieldsHandle } from "../../features/fields";
import { RequesterPicker, resolveRequester, type OnBehalf } from "../../features/contacts/RequesterPicker";
import { SelfService } from "../../features/kb/SelfService";
import { AiBadge, Button, ErrorNote, Page, PageHeader, Segmented, Spinner, useToast } from "../../components/ui";
import { PRIORITY, ago, ticketRef, useCatalog } from "../../lib/data";
import { useSimilar } from "../../features/tickets/data";
import { getLang, t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { api, errorText, supabase } from "../../lib/supabase";
import type { Priority } from "../../lib/types";
import { hasModule } from "../../features/modules";

interface Triage { application_id: string | null; intervention_type_id: string | null; priority: Priority; title: string; confidence: number; source: string }

/** Without a title yet (AI slow or off), the first sentence is one. */
const firstLine = (text: string) => { const s = text.trim().split(/\n|(?<=[.!?])\s/)[0]!; return s.length > 80 ? `${s.slice(0, 79)}…` : s.length < 3 ? text.trim().slice(0, 80) : s; };

export default function TicketNew() {
  const me = useMe();
  const nav = useNavigate();
  const toast = useToast();
  const qc = useQueryClient();
  const { data: catalog } = useCatalog(me.orgId);

  const [description, setDescription] = useState("");
  const [title, setTitle] = useState("");
  const [appId, setAppId] = useState("");
  const [typeId, setTypeId] = useState("");
  const [priority, setPriority] = useState<Priority>("normal");
  const [triage, setTriage] = useState<Triage | null>(null);
  const [thinking, setThinking] = useState(false);
  const [solved, setSolved] = useState(false);
  const [fields, setFields] = useState<Record<string, unknown>>({});
  const [who, setWho] = useState<OnBehalf>({ kind: "me" });
  const fieldsForm = useRef<CustomFieldsHandle>(null);
  const touched = useRef({ title: false, app: false, type: false, priority: false });
  const lastAsked = useRef("");
  const [details, setDetails] = useState(false);
  const { data: similar = [] } = useSimilar(me.orgId, title.trim().length > 8 ? title : description.trim().length >= 20 ? description.slice(0, 300) : "", null, true);

  // Debounced triage while typing; never overwrite a field the user set by hand.
  useEffect(() => {
    const text = description.trim();
    if (text.length < 20 || text === lastAsked.current) return;
    const id = setTimeout(async () => {
      lastAsked.current = text;
      setThinking(true);
      try {
        const r = await api<Triage>("/ai/triage", { orgId: me.orgId, text, lang: getLang() });
        setTriage(r);
        if (!touched.current.title) setTitle(r.title);
        if (!touched.current.app && r.application_id) setAppId(r.application_id);
        if (!touched.current.type && r.intervention_type_id) setTypeId(r.intervention_type_id);
        if (!touched.current.priority) setPriority(r.priority);
      } catch { /* triage is a convenience: the form works without it */ }
      finally { setThinking(false); }
    }, 900);
    return () => clearTimeout(id);
  }, [description, me.orgId]);

  const types = catalog?.types.filter((x) => !appId || x.application_id === appId) ?? [];

  const create = useMutation({
    mutationFn: async () => {
      // one transaction: the ticket and its custom field values (required ones are checked there)
      const other = await resolveRequester(me.orgId, who);
      const { data: id, error } = await supabase.rpc(other ? "create_ticket_for" : "create_ticket_with_fields", {
        ...other, p_org: me.orgId, p_title: title.trim().length >= 3 ? title.trim() : firstLine(description), p_description: description.trim(),
        p_priority: priority, p_application: appId || null, p_type: typeId || null, p_fields: fields,
      });
      if (error) throw new Error(errorText(error));
      void api(`/ai/tickets/${id}/estimate`).catch(() => {}); // refine the estimate in the background
      // read the routed row back: the after-insert trigger may have assigned it
      const { data: routed } = await supabase.from("tickets").select("id, assignee_id").eq("id", id as string).single();
      return routed ?? { id: id as string, assignee_id: null };
    },
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ["tickets"] });
      toast(who.kind !== "me" ? t("Request created.") : r.assignee_id ? t("Request sent and assigned. You'll get updates here.") : t("Request sent. It's in the queue and will be picked up shortly."));
      nav(`/app/tickets/${r.id}`);
    },
  });

  const ready = description.trim().length >= 10;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!ready || create.isPending) return;
    if (fieldsForm.current?.validate() === false) { setDetails(true); requestAnimationFrame(() => fieldsForm.current?.validate()); return; } // a required field is in there: open, then focus it
    create.mutate();
  };

  // the form stays mounted while the confirmation shows, so "I still need help" brings back the text and the panel as they were
  const confirmation = solved && (
      <div className="mx-auto mt-10 max-w-md animate-rise text-center">
        <div className="mx-auto mb-5 grid size-12 place-items-center rounded-full bg-ok/10 text-ok"><Check size={20} /></div>
        <h1 className="text-[26px] font-medium tracking-[-0.03em]">{t("Glad that sorted it.")}</h1>
        <p className="mt-2 text-[15px] text-mute">{t("No request was created. If the problem comes back, you can describe it again in a few seconds.")}</p>
        <div className="mt-7 flex flex-wrap justify-center gap-2">
          <Link to="/app" className="btn btn-solid" autoFocus>{t("Back to overview")}</Link>
          <button type="button" className="btn btn-ghost" onClick={() => setSolved(false)}>{t("I still need help")}</button>
        </div>
      </div>
  );

  return (
    <Page>
      {confirmation}
      <div hidden={solved}>
      <PageHeader title={t("New request")}>{t("Describe it in your own words. ProjectFlow fills in the details and finds the right person.")}</PageHeader>
      <form onSubmit={submit} noValidate className="grid items-start gap-4 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <div className="min-w-0">
          {me.isStaff && <RequesterPicker orgId={me.orgId} value={who} onChange={setWho} />}
          <div className="card p-4 sm:p-5">
            <label htmlFor="desc" className="label">{t("What's happening?")}</label>
            <textarea id="desc" autoFocus className="field min-h-36 resize-y text-reading" required minLength={10} maxLength={20000}
              placeholder={t("e.g. Since this morning my laptop won't start: the screen stays black after the logo. I have a client meeting at 2 pm.")}
              value={description} onChange={(e) => setDescription(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) submit(e); }} />
            <div className="mt-1.5 flex min-h-5 items-center gap-2 text-small text-mute" aria-live="polite">
              {thinking ? <><Spinner size={11} /> {t("Reading your request…")}</>
                : triage ? <><AiBadge source={triage.source} confidence={triage.confidence} /> {t("Details suggested. Change anything that looks off.")}</>
                : description.trim().length > 0 && description.trim().length < 20 ? t("Keep going: a sentence or two is enough.") : null}
            </div>
            <div className="mt-3">
              <label htmlFor="title" className="label">{t("Short title")}</label>
              <input id="title" className="field" maxLength={200} value={title} placeholder={t("Filled in from your description")}
                onChange={(e) => { touched.current.title = true; setTitle(e.target.value); }} />
            </div>
            <button type="button" aria-expanded={details} aria-controls="details" className="mt-3 flex min-h-9 w-full items-center gap-2 text-left text-body" onClick={() => setDetails(!details)}>
              <span className="font-medium underline underline-offset-2">{details ? t("Hide details") : t("Details##form")}</span>
              {!details && <span className="min-w-0 truncate text-mute">{[catalog?.apps.find((a) => a.id === appId)?.name, catalog?.types.find((x) => x.id === typeId)?.name, t("{priority} priority", { priority: PRIORITY[priority].label })].filter(Boolean).join(" · ")}</span>}
            </button>
            {/* hidden, not removed: required fields are still checked, and open this when one is missing */}
            <div id="details" hidden={!details} className="mt-2 space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="app" className="label">{t("Application")}</label>
                  <select id="app" className="field" value={appId} onChange={(e) => { touched.current.app = true; setAppId(e.target.value); setTypeId(""); }}>
                    <option value="">{t("Not sure / other")}</option>
                    {catalog?.apps.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                  </select>
                </div>
                <div>
                  <label htmlFor="type" className="label">{t("Type of problem")}</label>
                  <select id="type" className="field" value={typeId} onChange={(e) => { touched.current.type = true; setTypeId(e.target.value); }}>
                    <option value="">{t("Something else")}</option>
                    {types.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                  </select>
                </div>
              </div>
              <div>
                <p className="label">{t("How urgent is it?")}</p>
                <Segmented label={t("How urgent is it?")} value={priority} onChange={(p) => { touched.current.priority = true; setPriority(p); }}
                  options={(Object.keys(PRIORITY) as Priority[]).map((p) => ({ id: p, label: PRIORITY[p].label }))} />
                <p className="mt-1.5 text-small text-mute">{t("Critical means people can't work or a deadline is today.")}</p>
              </div>
              <CustomFieldsForm ref={fieldsForm} applicationId={appId || null} value={fields} onChange={setFields} />
            </div>
            <ErrorNote error={create.error} />
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <Button type="submit" loading={create.isPending} disabled={!ready} title="⌘Enter">{t("Send request")}</Button>
              <span className="text-small text-mute">{t("Routed instantly to the best available engineer")}</span>
            </div>
          </div>
        </div>
        <div className="min-w-0 space-y-4">
          {similar.length > 0 && (
            <section className="card p-4" aria-label={t("Already reported?")}>
              <h2 className="font-medium">{t("Already reported?")}</h2>
              <p className="text-small text-mute">{me.isStaff ? t("These open tickets look like this one.") : t("You already have an open request that looks like this one. Reply there to add details.")}</p>
              <ul className="mt-2">{similar.map((x) => (
                <li key={x.id}><a href={`/app/tickets/${x.id}`} target="_blank" rel="noopener" className="flex min-h-9 items-center gap-2 hover:underline"><span className="text-small text-mute tabular">{ticketRef(x.number)}</span><span className="min-w-0 flex-1 truncate font-medium">{x.title}</span><span className="text-small text-mute">{ago(x.created_at)}</span></a></li>
              ))}</ul>
            </section>
          )}
          {who.kind === "me" && hasModule(me, "kb") && <SelfService orgId={me.orgId} text={description} onSolved={() => setSolved(true)} />}
        </div>
      </form>
      </div>
    </Page>
  );
}
