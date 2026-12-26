/** Answer a ticket: always on screen, reply or internal note, with @mentions, canned replies on "/", files, and a status sent along. */
import clsx from "clsx";
import { useEffect, useId, useImperativeHandle, useRef, useState, type KeyboardEvent, type Ref } from "react";
import { Button, IconButton, Menu, Segmented, Spinner, AiBadge, Avatar, useToast } from "../../components/ui";
import { Lock, Message, Sparkle, X } from "../../components/icons";
import { PRIORITY, ticketRef, type Person } from "../../lib/data";
import { getLang, t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { useShortcuts } from "../../lib/shortcuts";
import { api, errorText, supabase } from "../../lib/supabase";
import type { TicketStatus } from "../../lib/types";
import { must } from "../admin/kit";
import { requesterName } from "../contacts/name";
import { uploadFile } from "../files/data";
import { Paperclip } from "../files/icons";
import { ACCEPT, problemWith, type FileEntity } from "../files/lib";
import { extractMentions, mentionQuery } from "../work/lib";
import { cannedText, useCanned, useRefreshTickets, type Canned, type Row } from "./data";
import { fillVars, movesFor, slashQuery, type StatusRow } from "./lib";
import { statusText, type Patch } from "./Status";
import { hasModule } from "../modules";

export interface ComposerHandle { focus: (internal: boolean) => void }
interface Draft { body: string; internal: boolean; then: Patch }
interface Staged { key: string; file: File; state: "ready" | "sending" | "failed"; comment?: string; internal?: boolean }
const NONE: Draft = { body: "", internal: false, then: {} };
// kept until it is sent, also after closing the browser. Files can't be kept: the browser won't store them.
const draftKey = (me: string, id: string) => `pf-draft:${me}:${id}`;
const load = (k: string): Draft => { try { return { ...NONE, ...(JSON.parse(localStorage.getItem(k) ?? "{}") as Partial<Draft>) }; } catch { return NONE; } };
const store = (k: string, d: Draft) => { try { if (d.body.trim()) localStorage.setItem(k, JSON.stringify(d)); else localStorage.removeItem(k); } catch { /* private mode: no draft */ } };

export function Composer({ ticket, lang, people, statuses, blocked, onTyping, notice, urgent, ref }: {
  ticket: Row; lang?: string | null; people?: Map<string, Person>; statuses?: StatusRow[]; blocked: (s: TicketStatus) => string | undefined; onTyping: (typing: boolean) => void; notice?: string | null; urgent?: boolean; ref: Ref<ComposerHandle>;
}) {
  const me = useMe();
  const toast = useToast();
  const refresh = useRefreshTickets();
  const listId = useId();
  const key = draftKey(me.id, ticket.id);
  const [d, setD] = useState(() => load(key));
  const { body, internal, then } = d;
  const edit = (x: Partial<Draft>) => setD((old) => ({ ...old, ...x }));
  useEffect(() => store(key, d), [key, d]);
  const [files, setFiles] = useState<Staged[]>([]);
  const [source, setSource] = useState<string | null>(null);
  const [busy, setBusy] = useState<"send" | "resolved" | "pending_user" | "draft" | null>(null);
  const [cannedLang, setCannedLang] = useState(lang ?? getLang());
  const [error, setError] = useState<string | null>(null);
  const area = useRef<HTMLTextAreaElement>(null), picker = useRef<HTMLInputElement>(null);
  const [caret, setCaret] = useState(0);
  const [active, setActive] = useState(0);
  const [dismissed, setDismissed] = useState<number | null>(null);
  const { data: canned = [] } = useCanned(me.orgId, me.isStaff);

  useImperativeHandle(ref, () => ({ focus: (note) => { if (me.isStaff) edit({ internal: note }); area.current?.focus(); } }));
  useEffect(() => { onTyping(!!body.trim()); }, [!!body.trim()]); // eslint-disable-line react-hooks/exhaustive-deps

  // ─── suggestions: "@" people, "/" canned replies
  const pool = [...(people?.values() ?? [])].filter((p) => p.id !== me.id && (!internal || p.role !== "requester"));
  const at = mentionQuery(body, caret), slash = me.isStaff && !at ? slashQuery(body, caret) : null;
  const token = at ?? slash;
  const low = (token?.query ?? "").toLowerCase();
  const options: { id: string; label: string; hint?: string | null; face?: Person; run: () => void }[] = !token || dismissed === token.start ? []
    : at ? pool.filter((p) => p.full_name.toLowerCase().startsWith(low) || p.full_name.toLowerCase().split(" ").some((w) => w.startsWith(low))).slice(0, 6)
        .map((p) => ({ id: p.id, label: p.full_name, hint: p.title, face: p, run: () => insert(`@${p.full_name} `, at.start) }))
    : canned.filter((c) => `${c.title} ${c.category}`.toLowerCase().includes(low)).slice(0, 8).map((c) => ({ id: c.id, label: c.title, hint: c.category, run: () => use(c, slash!.start) }));
  const index = Math.min(active, options.length - 1);

  const insert = (text: string, from = caret, patch: Partial<Draft> = {}) => {
    edit({ ...patch, body: body.slice(0, from) + text + body.slice(caret) });
    const pos = from + text.length;
    setCaret(pos); setActive(0);
    requestAnimationFrame(() => { area.current?.focus(); area.current?.setSelectionRange(pos, pos); });
  };
  const use = (c: Canned, from = caret) => {
    const moves = movesFor(ticket, me);
    const next: Patch = { ...then };
    if (c.set_status && moves.includes(c.set_status) && !blocked(c.set_status)) { next.status = c.set_status; next.status_id = c.set_status_id; }
    if (c.set_priority && c.set_priority !== ticket.priority && (me.isLead || PRIORITY[c.set_priority].weight > PRIORITY[ticket.priority].weight)) next.priority = c.set_priority;
    insert(fillVars(cannedText(c, cannedLang), { requester: requesterName(ticket, people), reference: ticketRef(ticket.number), agent: me.full_name }), from, { then: next });
  };

  // ─── files wait here until the message is sent
  const add = (list: Iterable<File>) => {
    for (const file of list) {
      const p = problemWith(file);
      if (p) toast(p === "too_big" ? t("“{name}” is over 25 MB. Compress it or share a link instead.", { name: file.name }) : p === "empty" ? t("“{name}” is empty.", { name: file.name })
        : t("“{name}” isn't a type we accept. Use PDF, images, Office documents, text or ZIP.", { name: file.name }), "bad");
      else setFiles((x) => [...x, { key: crypto.randomUUID(), file, state: "ready" }]);
    }
  };
  /** A file follows its message. On a customer's ticket a public one hangs off the ticket and is shared, which is what their portal reads. */
  const upload = async (list: Staged[], comment: string, note: boolean) => {
    const shared = !note && !!ticket.contact_id;
    const [entity, id]: [FileEntity, string] = shared ? ["ticket", ticket.id] : ["comment", comment];
    setFiles((x) => x.map((f) => (list.some((l) => l.key === f.key) ? { ...f, state: "sending" } : f)));
    await Promise.all(list.map(async (s) => {
      try {
        await uploadFile(ticket.org_id, entity, id, s.file, () => {});
        if (shared) {
          // shortcut: found again by name and size; return the row from uploadFile when that file is next touched
          const row = await must(supabase.from("attachments").select("id").eq("entity_type", "ticket").eq("entity_id", ticket.id).eq("filename", s.file.name.slice(0, 255)).eq("uploaded_by", me.id).order("created_at", { ascending: false }).limit(1).single());
          await must(supabase.from("attachments").update({ shared: true }).eq("id", row.id).select("id"));
        }
        setFiles((x) => x.filter((f) => f.key !== s.key));
      } catch { setFiles((x) => x.map((f) => (f.key === s.key ? { ...f, state: "failed", comment, internal: note } : f))); }
    }));
    refresh();
  };

  const send = async (status?: "resolved" | "pending_user") => {
    const text = body.trim();
    if (!text || busy) { if (!text) area.current?.focus(); return; }
    setBusy(status ?? "send"); setError(null);
    const id = crypto.randomUUID(), ready = files.filter((f) => f.state === "ready");
    const patch: Patch = internal ? {} : status ? { ...then, status, status_id: null } : then;
    try {
      await must(supabase.rpc("ticket_reply", {
        p_ticket: ticket.id, p_body: text, p_internal: internal, p_id: id, p_mentions: extractMentions(text, pool),
        p_status: patch.status ?? null, p_status_id: patch.status_id ?? null, p_priority: patch.priority ?? null,
      }));
      setD({ ...NONE, internal }); setSource(null); setCaret(0);
      refresh();
      if (ready.length) void upload(ready, id, internal);
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(null); area.current?.focus(); }
  };
  const draft = async () => {
    setBusy("draft");
    try { const r = await api<{ reply: string; source: string }>(`/ai/tickets/${ticket.id}/reply`); edit({ body: r.reply, internal: false }); setSource(r.source); area.current?.focus(); }
    catch (e) { toast(errorText(e), "bad"); }
    finally { setBusy(null); }
  };

  const moves = movesFor(ticket, me);
  const can = (s: TicketStatus) => me.isStaff && !internal && moves.includes(s);
  useShortcuts([
    { keys: "mod+Enter", label: t("Send"), run: () => void send() },
    ...(can("resolved") && !blocked("resolved") ? [{ keys: "mod+shift+Enter", label: t("Send and resolve"), run: () => void send("resolved") }] : []),
  ]);
  const onKey = (e: KeyboardEvent) => {
    if (!options.length || e.metaKey || e.ctrlKey) { if (e.key === "Escape") area.current?.blur(); return; }
    if (e.key === "ArrowDown") setActive((index + 1) % options.length);
    else if (e.key === "ArrowUp") setActive((index - 1 + options.length) % options.length);
    else if (e.key === "Enter" || e.key === "Tab") options[index]!.run();
    else if (e.key === "Escape") setDismissed(token!.start);
    else return;
    e.preventDefault();
  };
  const hasThen = !internal && (then.status || then.priority);

  return (
    <form aria-label={internal ? t("Internal note") : t("Reply")} onSubmit={(e) => { e.preventDefault(); void send(); }}
      onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); add(e.dataTransfer.files); }}
      className={clsx("sticky bottom-[calc(var(--bottombar,0px)+.5rem)] z-20 mt-4 rounded-xl border p-3 shadow-menu", internal ? "border-dashed border-warn bg-[linear-gradient(var(--color-warn-soft),var(--color-warn-soft))] bg-surface" : "border-line-strong bg-surface")}>
      {notice && <p role="status" className={clsx("mb-2 rounded-lg px-3 py-1.5 text-body", urgent ? "bg-warn-soft font-medium text-warn" : "bg-fg/[.05] text-mute")}>{notice}</p>}
      <div className="mb-1 flex flex-wrap items-center gap-2">
        {me.isStaff && <Segmented label={t("Reply or internal note")} value={internal ? "note" : "reply"} onChange={(v) => edit({ internal: v === "note" })}
          options={[{ id: "reply", label: t("Reply"), icon: <Message size={13} /> }, { id: "note", label: t("Internal note"), icon: <Lock size={13} /> }]} />}
        <span className={clsx("min-w-0 truncate text-small", internal ? "font-medium text-warn" : "text-mute")}>
          {internal ? t("Only your team sees this note.") : ticket.contacts ? t("This reply is emailed to {email}, outside your company.", { email: ticket.contacts.email }) : me.isStaff ? t("To {name}", { name: requesterName(ticket, people) }) : null}
        </span>
        {source && <AiBadge source={source} />}
      </div>
      <div className="relative">
        <textarea ref={area} value={body} maxLength={20000} rows={body.includes("\n") || body.length > 90 ? 5 : 2} aria-label={internal ? t("Internal note") : t("Reply")}
          role="combobox" aria-expanded={options.length > 0} aria-controls={listId} aria-autocomplete="list" aria-activedescendant={options.length ? `${listId}-${index}` : undefined}
          className="block max-h-[40svh] w-full resize-none bg-transparent px-1 py-1.5 text-reading outline-none placeholder:text-mute"
          placeholder={internal ? t("Note for the team only… @ to mention someone") : me.isStaff ? t("Write a reply… / for canned replies, @ to mention someone") : t("Write a reply…")}
          onChange={(e) => { edit({ body: e.target.value }); setCaret(e.target.selectionStart); setActive(0); setDismissed(null); }}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart)} onKeyDown={onKey}
          onPaste={(e) => { if (e.clipboardData.files.length) { e.preventDefault(); add(e.clipboardData.files); } }} />
        {options.length > 0 && (
          <ul id={listId} role="listbox" aria-label={at ? t("People to mention") : t("Canned replies")} className="absolute bottom-full left-0 z-10 mb-1 w-80 max-w-full overflow-hidden rounded-xl border border-line bg-surface py-1 shadow-menu">
            {options.map((o, i) => (
              <li key={o.id} id={`${listId}-${i}`} role="option" aria-selected={i === index} onMouseDown={(e) => { e.preventDefault(); o.run(); }} onMouseEnter={() => setActive(i)}
                className={clsx("flex min-h-9 cursor-pointer items-center gap-2 px-3 text-body", i === index && "bg-fg/[.06]")}>
                {o.face && <Avatar name={o.face.full_name} color={o.face.avatar_color} size={20} />}<span className="truncate">{o.label}</span><span className="ml-auto truncate text-small text-mute">{o.hint}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      {(files.length > 0 || hasThen) && (
        <div className="flex flex-wrap items-center gap-1.5 py-1">
          {hasThen && <span className="inline-flex items-center gap-1 rounded-md bg-fg/[.06] py-0.5 pl-2 text-small">{t("With this reply:")} <strong className="font-medium">{[then.status && statusText(then.status, then.status_id, statuses).label, then.priority && PRIORITY[then.priority].label].filter(Boolean).join(", ")}</strong>
            <button type="button" className="px-1.5 text-mute hover:text-fg" aria-label={t("Send without changing the ticket")} onClick={() => edit({ then: {} })}><X size={12} /></button></span>}
          {files.map((f) => (
            <span key={f.key} className={clsx("inline-flex max-w-60 items-center gap-1 rounded-md bg-fg/[.06] py-0.5 pl-2 text-small", f.state === "failed" && "text-bad")}>
              {f.state === "sending" ? <Spinner size={11} /> : <Paperclip size={12} />}<span className="truncate">{f.file.name}</span>
              {f.state === "failed" && <button type="button" className="font-medium underline" onClick={() => void upload([f], f.comment!, f.internal!)}>{t("Not sent. Try again")}</button>}
              {f.state !== "sending" && <button type="button" className="px-1.5 text-mute hover:text-fg" aria-label={t("Remove {name}", { name: f.file.name })} onClick={() => setFiles((x) => x.filter((y) => y.key !== f.key))}><X size={12} /></button>}
            </span>
          ))}
        </div>
      )}
      {error && <p role="alert" className="py-1 text-body text-bad">{error}</p>}
      <div className="flex flex-wrap items-center gap-1">
        <IconButton label={t("Attach files")} onClick={() => picker.current?.click()}><Paperclip size={16} /></IconButton>
        <input ref={picker} type="file" multiple hidden accept={ACCEPT} onChange={(e) => { add(e.target.files ?? []); e.target.value = ""; }} />
        {me.isStaff && <>
          {canned.length > 0 && <span data-menu="canned"><Menu search label={t("Canned replies")} button={t("Canned replies")} className="btn btn-quiet btn-sm" onSelect={(id) => use(canned.find((c) => c.id === id)!)}
            items={canned.map((c) => ({ id: c.id, label: c.title, hint: [c.category, c.set_status && statusText(c.set_status, c.set_status_id, statuses).label].filter(Boolean).join(" · ") }))} /></span>}
          {canned.some((c) => c.body && c.body_fr) && <button type="button" className="btn btn-quiet btn-sm uppercase" aria-label={t("Language of canned replies: {lang}", { lang: cannedLang === "fr" ? "Français" : "English" })} onClick={() => setCannedLang(cannedLang === "fr" ? "en" : "fr")}>{cannedLang}</button>}
          {!internal && hasModule(me, "ai") && <Button variant="quiet" size="sm" className={clsx(body.trim() && "max-sm:hidden")} loading={busy === "draft"} onClick={draft}><Sparkle size={13} /> {t("Draft reply")}</Button>}
        </>}
        <span className="ml-auto flex flex-wrap justify-end gap-1.5">
          {can("pending_user") && <Button variant="ghost" size="sm" className={clsx(!body.trim() && "max-sm:hidden")} loading={busy === "pending_user"} disabled={!body.trim() || !!blocked("pending_user")} title={blocked("pending_user")} onClick={() => void send("pending_user")}>{t("Send and wait")}</Button>}
          {can("resolved") && <Button variant="ghost" size="sm" className={clsx(!body.trim() && "max-sm:hidden")} loading={busy === "resolved"} disabled={!body.trim() || !!blocked("resolved")} title={blocked("resolved") ?? "⌘⇧Enter"} onClick={() => void send("resolved")}>{t("Send and resolve")}</Button>}
          <Button type="submit" size="sm" loading={busy === "send"} disabled={!body.trim()} title="⌘Enter">{internal ? t("Add note") : t("Send reply")}</Button>
        </span>
      </div>
    </form>
  );
}
