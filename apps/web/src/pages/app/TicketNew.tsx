import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Arrow, Check, Sparkle } from "../../components/icons";
import { CustomFieldsForm, type CustomFieldsHandle } from "../../features/fields";
import { SelfService } from "../../features/kb/SelfService";
import { AiBadge, ErrorNote, Page, PageHeader, Spinner, useToast } from "../../components/ui";
import { PRIORITY, useCatalog } from "../../lib/data";
import { getLang, t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { api, errorText, supabase } from "../../lib/supabase";
import type { Priority } from "../../lib/types";

interface Triage { application_id: string | null; intervention_type_id: string | null; priority: Priority; title: string; confidence: number; source: string }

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
  const fieldsForm = useRef<CustomFieldsHandle>(null);
  const touched = useRef({ title: false, app: false, type: false, priority: false });
  const lastAsked = useRef("");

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
      const { data: id, error } = await supabase.rpc("create_ticket_with_fields", {
        p_org: me.orgId, p_title: title.trim(), p_description: description.trim(),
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
      toast(r.assignee_id ? t("Request sent and assigned. You'll get updates here.") : t("Request sent. It's in the queue and will be picked up shortly."));
      nav(`/app/tickets/${r.id}`);
    },
  });

  const submit = (e: FormEvent) => { e.preventDefault(); if (title.trim().length >= 3 && fieldsForm.current?.validate() !== false) create.mutate(); };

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
      <PageHeader eyebrow={t("New request")} title={t("What's getting")} accent={t("in your way?")}>
        {t("Describe it in your own words. ProjectFlow fills in the details and finds the right person.")}
      </PageHeader>
      <form onSubmit={submit} noValidate className="grid gap-4 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <div className="min-w-0">
        <div className="card p-6">
          <label htmlFor="desc" className="label">{t("What's happening?")}</label>
          <textarea id="desc" className="field min-h-[220px] resize-y leading-relaxed" required minLength={10} maxLength={20000}
            placeholder={t("e.g. Since this morning my laptop won't start: the screen stays black after the logo. I have a client meeting at 2 pm.")}
            value={description} onChange={(e) => setDescription(e.target.value)} />
          <div className="mt-2 flex min-h-5 items-center gap-2 text-[12px] text-mute" aria-live="polite">
            {thinking ? <><Spinner size={11} /> {t("Reading your request…")}</>
              : triage ? <><AiBadge source={triage.source} confidence={triage.confidence} /> {t("Details suggested. Change anything that looks off.")}</>
              : description.trim().length > 0 && description.trim().length < 20 ? t("Keep going: a sentence or two is enough.") : null}
          </div>
          <div className="mt-6">
            <label htmlFor="title" className="label">{t("Short title")}</label>
            <input id="title" className="field" required minLength={3} maxLength={200} value={title} placeholder={t("A few words that sum it up")}
              onChange={(e) => { touched.current.title = true; setTitle(e.target.value); }} />
          </div>
        </div>
        <SelfService orgId={me.orgId} text={description} onSolved={() => setSolved(true)} />
        </div>

        <div className="card flex flex-col p-6 lg:sticky lg:top-20 lg:self-start">
          <div className="space-y-5">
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
            <fieldset>
              <legend className="label">{t("How urgent is it?")}</legend>
              <div className="grid grid-cols-2 gap-2">
                {(Object.keys(PRIORITY) as Priority[]).map((p) => (
                  <label key={p} className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2.5 text-[13px] transition-colors ${priority === p ? "border-ink bg-ink text-on-ink" : "border-line bg-surface hover:border-line-strong"}`}>
                    <input type="radio" name="priority" className="sr-only" checked={priority === p} onChange={() => { touched.current.priority = true; setPriority(p); }} />
                    <span className="size-2 rounded-full" style={{ background: PRIORITY[p].tone }} />{PRIORITY[p].label}
                  </label>
                ))}
              </div>
              <p className="mt-2 text-[11.5px] text-dim">{t("Critical means people can't work or a deadline is today.")}</p>
            </fieldset>
            <CustomFieldsForm ref={fieldsForm} applicationId={appId || null} value={fields} onChange={setFields} />
          </div>
          <div className="mt-auto pt-6">
            <ErrorNote error={create.error} />
            <button className="btn btn-rose mt-3 h-11 w-full" disabled={create.isPending || title.trim().length < 3 || description.trim().length < 10}>
              {create.isPending ? <Spinner /> : <>{t("Send request")} <Arrow size={15} /></>}
            </button>
            <p className="mt-3 flex items-center justify-center gap-1.5 text-[11.5px] text-dim"><Sparkle size={11} /> {t("Routed instantly to the best available engineer")}</p>
          </div>
        </div>
      </form>
      </div>
    </Page>
  );
}
