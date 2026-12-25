/** Entry of /gallery.html: dev server only, no session and no data. e2e/gallery.spec.ts drives it. */
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import type { TicketStatus } from "../lib/types";
import { PrefsProvider, t } from "../lib/prefs";
import { useShortcuts } from "../lib/shortcuts";
import "../styles.css";
import { Bell, Plus, Search, X } from "./icons";
import { ShortcutHelp } from "./ShortcutHelp";
import { AiBadge, Avatar, Button, DataState, Dialog, Empty, ErrorNote, IconButton, Kbd, Menu, Page, PageHeader, PrefsSwitch, PriorityTag, Segmented, Select, SlaText, StatusPill, ToastProvider, Tooltip, useConfirm, useToast } from "./ui";

const HOUR = 3_600_000, now = Date.now();
const sla = (from: number, due: number, status: TicketStatus = "in_progress") => ({ status, created_at: new Date(now + from * HOUR).toISOString(), resolution_due: new Date(now + due * HOUR).toISOString(), resolved_at: status === "resolved" ? new Date(now).toISOString() : null });
const PEOPLE = ["Karim Haddad", "Sarah Benali", "Omar Idrissi", "Léa Moreau", "Élodie Petit", "Hugo Bernard", "Inès Faure", "Jules Garnier", "Leila Mansouri"].map((label, i) => ({ id: `p${i}`, label, icon: <Avatar name={label} size={16} /> }));
const query = (q: object) => ({ data: undefined as string[] | undefined, isError: false, error: null, refetch: () => {}, ...q });

const Block = ({ name, children }: { name: string; children: React.ReactNode }) => (
  <section aria-label={name} className="card p-4"><h2 className="eyebrow mb-3">{name}</h2><div className="flex flex-wrap items-center gap-3">{children}</div></section>
);

function Parts() {
  const [view, setView] = useState("open"), [owner, setOwner] = useState("p3"), [open, setOpen] = useState(false), [last, setLast] = useState("");
  const [confirm, dialog] = useConfirm();
  const toast = useToast();
  useShortcuts([{ keys: "c", label: t("New request"), run: () => setLast("c") }, { keys: "g t", label: t("Tickets"), run: () => setLast("g t") }, { keys: "mod+Enter", label: t("Send reply"), run: () => setLast("mod+Enter") }]);
  return (
    <div className="grid gap-3 md:grid-cols-2">
      <Block name="Button">
        <Button>{t("Save")}</Button><Button variant="danger">{t("Delete")}</Button><Button variant="ghost">{t("Cancel")}</Button><Button variant="quiet">{t("Close")}</Button>
        <Button size="sm" variant="ghost">{t("Try again")}</Button><Button loading>{t("Save")}</Button><Button disabled>{t("Save")}</Button><Button variant="ghost" disabled>{t("Cancel")}</Button>
        <IconButton label={t("Search")} keys="/"><Search /></IconButton><IconButton label={t("Notifications")} variant="ghost"><Bell /></IconButton>
        <Tooltip label={t("Reload")}><Button variant="ghost">{t("Search")}</Button></Tooltip>
      </Block>
      <Block name="Segmented, Select, Menu">
        <Segmented label={t("Status")} value={view} onChange={setView} options={[{ id: "open", label: t("Open"), count: 12 }, { id: "queued", label: t("Queued"), count: 3 }, { id: "done", label: t("Resolved##count") }]} />
        <Select className="!w-auto" label={t("Priority")}><option>{t("All priorities")}</option><option>{t("Critical")}</option></Select>
        <Menu label={t("Assignee")} value={owner} items={PEOPLE} onSelect={setOwner} button={PEOPLE.find((p) => p.id === owner)!.label} />
        <Menu label={t("Status")} onSelect={setLast} button={<>{t("Status")}</>} items={[{ id: "new", label: t("New") }, { id: "off", label: t("Assigned"), disabled: true }, { id: "blocked", label: t("Blocked"), keys: "s" }, { id: "delete", label: t("Delete"), danger: true }]} />
      </Block>
      <Block name="Fields">
        <label className="w-full"><span className="label">{t("Title")}</span><input className="field" placeholder={t("Search")} /></label>
        <label className="w-full"><span className="label">{t("Description")}</span><textarea className="field" rows={2} aria-invalid /></label>
        <input className="field" disabled value={t("Closed")} aria-label={t("Closed")} readOnly />
        <label className="flex items-center gap-2 text-body"><input type="checkbox" defaultChecked />{t("Notifications")}</label>
        <ErrorNote error={new Error(t("Something went wrong"))} />
      </Block>
      <Block name="Status">
        {(["new", "queued", "assigned", "in_progress", "pending_user", "resolved"] as const).map((s) => <StatusPill key={s} status={s} />)}
        <PriorityTag priority="critical" /><PriorityTag priority="high" /><PriorityTag priority="low" /><AiBadge confidence={0.9} />
        <SlaText ticket={sla(-90, -50)} /><SlaText ticket={sla(-20, 3.5)} /><SlaText ticket={sla(-1, 20)} /><SlaText ticket={sla(-1, 100)} /><SlaText ticket={sla(-9, 9, "resolved")} />
        {(["bad", "warn", "ok"] as const).map((x) => <span key={x} className={{ bad: "bg-bad-soft text-bad", warn: "bg-warn-soft text-warn", ok: "bg-ok-soft text-ok" }[x] + " rounded-md px-2 py-0.5 text-small"}>{x}</span>)}
        <Kbd keys="mod+k" /><Kbd keys="g t" />
      </Block>
      <Block name="Overlays">
        <Button variant="ghost" onClick={() => setOpen(true)}>{t("Title")}</Button>
        <Button variant="ghost" onClick={async () => setLast(String(await confirm({ title: t("Delete this comment?"), body: t("Something went wrong"), action: t("Delete comment"), danger: true })))}>{t("Delete comment")}</Button>
        <Button variant="ghost" onClick={() => toast(t("Something went wrong"), "bad")}><Bell size={14} />{t("Notifications")}</Button>
        <output data-testid="last" className="text-body text-mute">{last}</output>
        {dialog}
        <Dialog open={open} onClose={() => setOpen(false)} title={t("New request")} footer={<><Button variant="ghost" onClick={() => setOpen(false)}>{t("Cancel")}</Button><Button>{t("Save")}</Button></>}>
          <label className="label" htmlFor="g-title">{t("Title")}</label><input id="g-title" className="field" />
          <div className="mt-3"><Menu label={t("Assignee")} value={owner} items={PEOPLE} onSelect={setOwner} button={PEOPLE.find((p) => p.id === owner)!.label} /></div>
        </Dialog>
      </Block>
      <section className="navy space-y-3 rounded-xl p-4" aria-label="Navy">
        <h2 className="eyebrow">.navy</h2>
        <p className="text-reading">{t("Service desk")} <span className="text-mute">{t("Service desk")}</span> <span className="text-dim">{t("Service desk")}</span></p>
        <div className="flex flex-wrap items-center gap-3"><Button>{t("Save")}</Button><Button variant="danger">{t("Delete")}</Button><Button variant="ghost">{t("Cancel")}</Button><Button disabled>{t("Save")}</Button><StatusPill status="queued" /><SlaText ticket={sla(-90, -50)} />
          <Menu label={t("Assignee")} value={owner} items={PEOPLE.slice(0, 4)} onSelect={setOwner} button={PEOPLE.find((p) => p.id === owner)!.label} /></div>
        <input className="field" placeholder={t("Search")} aria-label={t("Search")} />
      </section>
      {[{}, { isError: true }, { data: ["TCK-0042"], isError: true }, { data: [] as string[] }].map((q, i) => (
        <Block key={i} name={`DataState ${["loading", "error", "stale", "empty"][i]}`}>
          <div className="w-full"><DataState query={query(q)} compact empty={<Empty title={t("You're all caught up.")} />}>{(rows) => <p className="text-body">{rows.join()}</p>}</DataState></div>
        </Block>
      ))}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode><ToastProvider><PrefsProvider><Gallery /></PrefsProvider></ToastProvider></StrictMode>,
);
function Gallery() {
  return (
    <Page wide>
      <PageHeader eyebrow={t("Tickets")} title="Work in" accent="flight." tabs={<nav className="seg" aria-label={t("Tickets")}><a href="#a" aria-current="page">{t("Open")}</a><a href="#b">{t("All")}</a></nav>}
        actions={<><PrefsSwitch /><Button><Plus size={14} />{t("New request")}</Button><IconButton label={t("Close")}><X /></IconButton></>}>{t("Something went wrong")}</PageHeader>
      <Parts />
      <ShortcutHelp />
    </Page>
  );
}
