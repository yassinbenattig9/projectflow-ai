import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { useEffect, useRef, useState } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { Bell, Folder, Home, Inbox, Logo, Logout, Menu, Plus, Search, X } from "../../components/icons";
import { Avatar, PrefsSwitch, Spinner } from "../../components/ui";
import { FEATURES } from "../../features/registry";
import { localizeNote } from "../../lib/notes";
import { getLang, t } from "../../lib/prefs";
import { ago, ticketRef, useLive } from "../../lib/data";
import { useMe, useSession } from "../../lib/session";
import { supabase } from "../../lib/supabase";
import type { Availability, Notification } from "../../lib/types";

const AVAILABILITY: { id: Availability; label: string; tone: string }[] = [
  { id: "available", get label() { return t("Available"); }, tone: "#1fa86b" },
  { id: "busy", get label() { return t("Busy"); }, tone: "#e0a13a" },
  { id: "away", get label() { return t("Away"); }, tone: "#a0a8b5" },
];

function useClickOutside(onOut: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const h = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && onOut();
    const k = (e: KeyboardEvent) => e.key === "Escape" && onOut();
    document.addEventListener("mousedown", h); document.addEventListener("keydown", k);
    return () => { document.removeEventListener("mousedown", h); document.removeEventListener("keydown", k); };
  }, [onOut]);
  return ref;
}

function Notifications() {
  const me = useMe();
  const qc = useQueryClient();
  const nav = useNavigate();
  const [open, setOpen] = useState(false);
  const ref = useClickOutside(() => setOpen(false));
  const key = ["notifications", me.id];
  useLive("notifications", [key], `user_id=eq.${me.id}`);
  const { data = [] } = useQuery({
    queryKey: key,
    queryFn: async () => {
      const { data, error } = await supabase.from("notifications").select("*").eq("user_id", me.id).order("created_at", { ascending: false }).limit(30);
      if (error) throw error;
      return data as Notification[];
    },
  });
  const unread = data.filter((n) => !n.read_at).length;
  const markAll = useMutation({
    mutationFn: async () => { await supabase.from("notifications").update({ read_at: new Date().toISOString() }).eq("user_id", me.id).is("read_at", null); },
    onSuccess: () => qc.invalidateQueries({ queryKey: key }),
  });
  const openOne = async (n: Notification) => {
    setOpen(false);
    if (!n.read_at) await supabase.from("notifications").update({ read_at: new Date().toISOString() }).eq("id", n.id);
    qc.invalidateQueries({ queryKey: key });
    if (n.entity_type === "ticket") nav(`/app/tickets/${n.entity_id}`);
    if (n.entity_type === "project") nav(`/app/projects/${n.entity_id}`);
    if (n.entity_type === "timesheet") nav(n.type === "timesheet_submitted" ? "/app/time?tab=team" : "/app/time");
    if (n.entity_type === "leave") nav("/app/time?tab=leave");
    if (n.entity_type === "task") nav(`/app/my-work?task=${n.entity_id}`);
    if (n.entity_type === "email") nav("/app/email");
  };
  return (
    <div className="relative" ref={ref}>
      <button className="btn btn-quiet btn-sm relative !px-2" onClick={() => setOpen(!open)} aria-label={t("Notifications, {n} unread", { n: unread })} aria-expanded={open}>
        <Bell size={17} />
        {unread > 0 && <span className="absolute right-1 top-1 grid min-w-4 place-items-center rounded-full bg-rose px-1 text-[9.5px] font-semibold text-white tabular">{unread > 9 ? "9+" : unread}</span>}
      </button>
      {open && (
        <div className="absolute right-0 z-50 mt-2 w-[min(380px,calc(100vw-24px))] animate-rise overflow-hidden rounded-2xl border border-line bg-surface shadow-[0_24px_60px_-24px_rgb(14_26_43/.45)]">
          <div className="flex items-center justify-between border-b border-line px-4 py-3">
            <p className="text-sm font-medium">{t("Notifications")}</p>
            {unread > 0 && <button className="text-[12px] text-mute hover:text-fg" onClick={() => markAll.mutate()}>{t("Mark all as read")}</button>}
          </div>
          <ul className="max-h-[60vh] overflow-y-auto">
            {data.length === 0 && <li className="px-4 py-10 text-center text-sm text-mute">{t("You're all caught up.")}</li>}
            {data.map((n) => (
              <li key={n.id}>
                <button onClick={() => openOne(n)} className="flex w-full gap-3 border-b border-line px-4 py-3 text-left hover:bg-fg/[.03]">
                  <span className={clsx("mt-1.5 size-1.5 shrink-0 rounded-full", n.read_at ? "bg-transparent" : "bg-ink")} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13.5px]">{localizeNote(n.title)}</span>
                    {n.body && <span className="block truncate text-[12px] text-mute">{localizeNote(n.body)}</span>}
                  </span>
                  <span className="shrink-0 text-[11px] text-dim">{ago(n.created_at)}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function AvailabilityPicker() {
  const me = useMe();
  const qc = useQueryClient();
  const [pending, setPending] = useState<Availability | null>(null);
  const value = pending ?? me.membership.availability;
  const set = useMutation({
    mutationFn: async (v: Availability) => {
      const { error } = await supabase.rpc("set_availability", { p_org: me.orgId, p_value: v });
      if (error) throw error;
    },
    onMutate: (v) => setPending(v),
    onSettled: async () => {
      await Promise.all([qc.invalidateQueries({ queryKey: ["me"] }), qc.invalidateQueries({ queryKey: ["people"] })]);
      setPending(null); // show the server's value again: the new one, or the old one if the save failed
    },
  });
  if (!me.isStaff) return null;
  return (
    <div className="flex rounded-lg border border-line p-0.5" role="radiogroup" aria-label={t("Your availability")}>
      {AVAILABILITY.map((a) => (
        <button key={a.id} role="radio" aria-checked={value === a.id} onClick={() => set.mutate(a.id)} title={a.label}
          className={clsx("flex items-center gap-1.5 rounded-md px-2 py-1 text-[11.5px] transition-colors", value === a.id ? "bg-fg/[.08] text-fg" : "text-mute hover:text-fg")}>
          <span className="size-1.5 rounded-full" style={{ background: a.tone }} />
          {/* below sm only the current status shows its word; the others are dots with a tooltip */}
          <span className={value === a.id ? "" : "sr-only sm:not-sr-only"}>{a.label}</span>
        </button>
      ))}
    </div>
  );
}

function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const me = useMe();
  const nav = useNavigate();
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const { data: tickets = [], isFetching } = useQuery({
    queryKey: ["palette", q],
    enabled: open && q.trim().length > 1,
    queryFn: async () => {
      const n = Number(q.replace(/\D/g, ""));
      let query = supabase.from("tickets").select("id, number, title, status").eq("org_id", me.orgId).limit(6);
      query = n ? query.or(`number.eq.${n},title.ilike.%${q.replace(/[%,()]/g, "")}%`) : query.ilike("title", `%${q.replace(/[%,()]/g, "")}%`);
      const { data } = await query;
      return data ?? [];
    },
  });
  const { data: found = [] } = useQuery({
    queryKey: ["palette-features", q, getLang()],
    enabled: open && q.trim().length > 1,
    queryFn: async () => (await Promise.all(FEATURES.filter((f) => f.search).map((f) =>
      f.search!(me.orgId, q.trim(), getLang()).catch(() => [])))).flat(),
  });
  const pages = [
    { label: t("Overview"), to: "/app" }, { label: t("Tickets"), to: "/app/tickets" }, { label: t("New ticket"), to: "/app/tickets/new" },
    { label: t("Board"), to: "/app/board" }, { label: t("Projects"), to: "/app/projects" }, { label: t("New project"), to: "/app/projects/new" },
    ...FEATURES.flatMap((f) => f.commands ?? []).filter((c) => !c.show || c.show(me)).map((c) => ({ label: c.label(), to: c.to })),
  ].filter((p) => p.label.toLowerCase().includes(q.toLowerCase()));
  const items = [...pages.map((p) => ({ key: p.to, label: p.label, hint: t("Go to"), to: p.to })),
    ...tickets.map((t) => ({ key: t.id, label: t.title, hint: ticketRef(t.number), to: `/app/tickets/${t.id}` })),
    ...found.map((r) => ({ key: r.to, label: r.label, hint: r.hint, to: r.to }))];

  useEffect(() => {
    if (!open) return;
    setQ(""); setActive(0);
  }, [open]);
  useEffect(() => setActive(0), [q]);
  if (!open) return null;
  const go = (to: string) => { onClose(); nav(to); };
  return (
    <div className="fixed inset-0 z-[80] grid place-items-start bg-navy/40 px-4 pt-[14vh] backdrop-blur-sm" onMouseDown={onClose}>
      <div role="dialog" aria-modal="true" aria-label={t("Command palette")} className="mx-auto w-full max-w-[560px] animate-rise overflow-hidden rounded-2xl border border-line bg-surface shadow-[0_40px_100px_-30px_rgb(14_26_43/.55)]" onMouseDown={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-3 border-b border-line px-4">
          <Search size={16} className="text-mute" />
          <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("Jump to a page or search tickets…")} aria-label={t("Search")}
            className="h-14 flex-1 bg-transparent text-[15px] outline-none placeholder:text-dim"
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.min(items.length - 1, a + 1)); }
              if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(0, a - 1)); }
              if (e.key === "Enter" && items[active]) go(items[active].to);
              if (e.key === "Escape") onClose();
              if (e.key === "Tab") e.preventDefault(); // the input is the only stop; arrows move through results
            }} />
          {isFetching && <Spinner />}
        </div>
        <ul className="max-h-[50vh] overflow-y-auto p-2">
          {items.length === 0 && <li className="px-3 py-8 text-center text-sm text-mute">{t("Nothing matches “{q}”.", { q })}</li>}
          {items.map((it, i) => (
            <li key={it.key}>
              <button onMouseEnter={() => setActive(i)} onClick={() => go(it.to)} className={clsx("flex w-full items-center justify-between rounded-lg px-3 py-2.5 text-left text-[14px]", i === active && "bg-fg/[.06]")}>
                <span className="truncate">{it.label}</span><span className="ml-4 shrink-0 font-mono text-[11px] text-dim">{it.hint}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

export default function Layout() {
  const me = useMe();
  const { signOut } = useSession();
  const loc = useLocation();
  const [palette, setPalette] = useState(false);
  const opener = useRef<HTMLElement | null>(null);
  // the mobile drawer is a modal <dialog>: the page behind goes inert (focus stays inside), Escape closes it
  const drawer = useRef<HTMLDialogElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  // remember who opened the palette before autoFocus moves focus, and give focus back when it closes.
  // Close the drawer first, or the palette would open inert behind it.
  const openPalette = () => { drawer.current?.close(); opener.current = document.activeElement as HTMLElement | null; setPalette(true); };
  const wasOpen = useRef(false);
  useEffect(() => {
    if (wasOpen.current && !palette) opener.current?.focus();
    wasOpen.current = palette;
  }, [palette]);
  const [mobileNav, setMobileNav] = useState(false);
  useEffect(() => setMobileNav(false), [loc.pathname]);
  useEffect(() => {
    const d = drawer.current;
    if (mobileNav && !d?.open) d?.showModal();
    else if (!mobileNav && d?.open) d.close();
  }, [mobileNav]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); if (wasOpen.current) setPalette(false); else openPalette(); } };
    addEventListener("keydown", k);
    return () => removeEventListener("keydown", k);
  }, []);

  const core = [
    { to: "/app", label: () => t("Overview"), icon: <Home size={16} />, end: true, order: 10 },
    { to: "/app/tickets", label: () => (me.isStaff ? t("Tickets") : t("My requests")), icon: <Inbox size={16} />, order: 20 },
    { to: "/app/projects", label: () => t("Projects"), icon: <Folder size={16} />, order: 40 },
  ];
  const all = [...core, ...FEATURES.flatMap((f) => f.nav ?? []).filter((n) => !n.show || n.show(me))].sort((a, b) => a.order - b.order);
  const links = all.filter((l) => !("section" in l) || l.section !== "admin");
  const adminLinks = all.filter((l) => "section" in l && l.section === "admin");
  const navLink = (l: (typeof all)[number]) => (
    <NavLink key={l.to} to={l.to} end={l.end} className={({ isActive }) => clsx(
      "flex items-center gap-3 rounded-[10px] px-3 py-2 text-[14.5px] transition-colors",
      isActive ? "bg-ink font-medium text-on-ink" : "text-mute hover:bg-fg/[.05] hover:text-fg")}>
      {l.icon}{l.label()}
    </NavLink>
  );

  const sidebar = (
    <div className="flex h-full flex-col p-4">
      <Link to="/app" className="mb-7 flex items-center gap-2 px-2 pt-1 text-[16px] font-semibold tracking-[-0.03em]"><Logo size={22} />ProjectFlow</Link>
      <Link to="/app/tickets/new" className="btn btn-ghost mb-6 w-full"><Plus size={15} /> {t("New request")}</Link>
      <nav aria-label={t("Main")} className="-mr-2 min-h-0 flex-1 space-y-0.5 overflow-y-auto pr-2">
        {links.map(navLink)}
        {adminLinks.length > 0 && <p className="eyebrow px-3 pb-1 pt-5">{t("Workspace")}</p>}
        {adminLinks.map(navLink)}
      </nav>
      <button onClick={openPalette} className="mt-6 flex items-center gap-2 rounded-lg border border-line px-3 py-2 text-[12.5px] text-mute hover:border-line-strong hover:text-fg">
        <Search size={14} /> {t("Search")} <kbd className="ml-auto rounded border border-line px-1.5 font-mono text-[10px]">⌘K</kbd>
      </button>
      <div className="mt-4 space-y-3 border-t border-line pt-4">
        <PrefsSwitch className="px-1" />
        <div className="flex items-center gap-3 px-1">
          <Avatar name={me.full_name} color={me.avatar_color} size={32} />
          <div className="min-w-0 flex-1">
            <p className="truncate text-[13px] font-medium">{me.full_name}</p>
            <p className="truncate text-[11.5px] capitalize text-mute">{t(me.role)} · {me.orgName}</p>
          </div>
          <button className="btn btn-quiet btn-sm !px-2" onClick={signOut} aria-label={t("Sign out")} title={t("Sign out")}><Logout size={15} /></button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-[100svh] bg-paper lg:grid lg:grid-cols-[232px_minmax(0,1fr)]">
      <aside className="sticky top-0 hidden h-[100svh] border-r border-line bg-paper lg:block">{sidebar}</aside>
      <dialog ref={drawer} id="mobile-nav" aria-label={t("Main")} onClose={() => { setMobileNav(false); if (document.activeElement === document.body) menuButton.current?.focus(); }}
        // a click on the backdrop lands on the dialog itself, outside its box
        onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); if (e.clientX > r.right || e.clientY > r.bottom) setMobileNav(false); }}
        className="fixed inset-y-0 left-0 m-0 h-full max-h-none w-[272px] max-w-none animate-rise border-r border-line bg-paper p-0 text-fg backdrop:bg-navy/40 backdrop:backdrop-blur-sm">
        {mobileNav && <>
          {sidebar}
          <button className="btn btn-quiet btn-sm absolute right-3 top-4 !px-2" onClick={() => setMobileNav(false)} aria-label={t("Close navigation")}><X /></button>
        </>}
      </dialog>
      <div className="min-w-0">
        <div className="sticky top-0 z-40 flex h-14 items-center gap-3 border-b border-line bg-paper/90 px-4 backdrop-blur-xl md:px-8">
          <button ref={menuButton} className="btn btn-quiet btn-sm !px-2 lg:hidden" onClick={() => setMobileNav(true)} aria-label={t("Open navigation")}
            aria-haspopup="dialog" aria-expanded={mobileNav} aria-controls="mobile-nav"><Menu size={18} /></button>
          <span className="hidden min-w-0 truncate text-[12.5px] text-dim sm:inline">{me.orgName}</span>
          <div className="ml-auto flex min-w-0 items-center gap-2">
            {FEATURES.flatMap((f) => f.topbar ?? []).map((W, i) => <W key={i} />)}
            <AvailabilityPicker />
            <Notifications />
          </div>
        </div>
        <main><Outlet /></main>
      </div>
      <CommandPalette open={palette} onClose={() => setPalette(false)} />
    </div>
  );
}
