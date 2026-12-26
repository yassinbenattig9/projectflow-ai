import { useQuery } from "@tanstack/react-query";
import clsx from "clsx";
import { Suspense, useEffect, useRef, useState } from "react";
import { Link, Outlet, useLocation, useNavigate } from "react-router-dom";
import { Menu as Lines, Plus, Search, X } from "../../components/icons";
import { ShortcutHelp } from "../../components/ShortcutHelp";
import { Avatar, IconButton, Kbd, Spinner, Tooltip } from "../../components/ui";
import { availabilityLabel, roleLabel } from "../../features/admin/kit";
import { feature as copilot } from "../../features/copilot";
import { DeletionBanner } from "../../features/lifecycle/DeletionBanner";
import { hasModule } from "../../features/modules";
import { FEATURES } from "../../features/registry";
import { CreateMenu, TaskDialog, openCreate } from "../../features/shell/Create";
import { places, settingsPlace, type Place } from "../../features/shell/nav";
import { Notifications } from "../../features/shell/Notifications";
import { Palette } from "../../features/shell/Palette";
import { saveRecent } from "../../features/shell/search";
import { UserPanel } from "../../features/shell/UserPanel";
import { WorkspaceSwitcher, useClickOutside } from "../../features/workspaces/Switcher";
import { useFollowLink } from "../../features/workspaces/lib";
import { t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { useShortcuts } from "../../lib/shortcuts";
import { supabase } from "../../lib/supabase";

/** Customers earns its place in the sidebar once somebody wrote in. */
function useHasCustomers() {
  const me = useMe();
  return useQuery({
    queryKey: ["has-contacts", me.orgId], enabled: me.isStaff, staleTime: 5 * 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.from("contacts").select("id").eq("org_id", me.orgId).limit(1);
      if (error) throw error;
      return data.length > 0;
    },
  }).data ?? false;
}

function UserMenu({ narrow }: { narrow: boolean }) {
  const me = useMe();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const ref = useClickOutside(() => setOpen(false));
  return (
    <div className="relative" ref={ref} onKeyDown={(e) => { if (e.key === "Escape" && open) button.current?.focus(); }}
      onBlur={(e) => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}>
      {open && (
        <div role="group" aria-label={t("Your menu")} className="absolute bottom-full left-0 z-50 mb-2 w-80 animate-pop rounded-xl border border-line-strong bg-raised p-2 shadow-menu">
          <UserPanel onDone={() => setOpen(false)} />
        </div>
      )}
      <button ref={button} type="button" aria-expanded={open} aria-label={t("Your menu")} title={narrow ? me.full_name : undefined} onClick={() => setOpen(!open)}
        className={clsx("flex w-full items-center gap-2.5 rounded-lg p-1.5 text-left hover:bg-fg/[.05]", narrow && "justify-center")}>
        <Avatar name={me.full_name} color={me.avatar_color} size={28} />
        {!narrow && <span className="min-w-0 flex-1">
          <span className="block truncate text-body font-medium">{me.full_name}</span>
          <span className="block truncate text-small text-mute">{me.isStaff ? availabilityLabel(me.membership.availability) : roleLabel(me.role)}</span>
        </span>}
      </button>
    </div>
  );
}

function PlaceLink({ place, on, narrow, big }: { place: Place; on: boolean; narrow?: boolean; big?: boolean }) {
  const link = (
    <Link to={place.to} aria-current={on ? "page" : undefined} aria-label={narrow ? place.label : undefined}
      className={clsx("flex items-center gap-2.5 rounded-lg text-body", big ? "min-h-11 px-3" : "h-8 px-2.5", narrow && "justify-center",
        on ? "bg-fg/[.08] font-semibold text-fg" : "text-mute hover:bg-fg/[.05] hover:text-fg")}>
      <span aria-hidden className="grid size-4 shrink-0 place-items-center">{place.icon}</span>{!narrow && <span className="truncate">{place.label}</span>}
    </Link>
  );
  return narrow ? <Tooltip label={place.label} keys={place.keys}>{link}</Tooltip> : link;
}

const stored = () => { try { return localStorage.getItem("pf-sidebar") === "narrow"; } catch { return false; } };

export default function Layout() {
  const me = useMe();
  const loc = useLocation();
  const nav = useNavigate();
  const switching = useFollowLink();
  const customers = useHasCustomers();
  const [palette, setPalette] = useState(false);
  const [task, setTask] = useState(false);
  const [narrow, setNarrow] = useState(stored);
  const fold = () => { try { localStorage.setItem("pf-sidebar", narrow ? "wide" : "narrow"); } catch { /* private mode */ } setNarrow(!narrow); };

  // the phone's "More" sheet is a modal <dialog>: the page behind goes inert, Escape closes it, focus returns to its button
  const sheet = useRef<HTMLDialogElement>(null);
  const [more, setMore] = useState(false);
  useEffect(() => setMore(false), [loc.pathname, loc.search]);
  useEffect(() => {
    const d = sheet.current;
    if (more && !d?.open) d?.showModal();
    else if (!more && d?.open) d.close();
  }, [more]);
  useEffect(() => saveRecent(me.orgId, loc.pathname, loc.search), [me.orgId, loc.pathname, loc.search]);

  const main = places(me, customers), settings = settingsPlace(), all = [...main, settings];
  const here = all.find((p) => p.lit.test(loc.pathname));
  useShortcuts([
    { keys: "mod+k", label: t("Search and commands"), run: () => setPalette(true) },
    { keys: "/", label: t("Search"), run: () => setPalette(true) },
    { keys: "c", label: t("Create"), run: openCreate },
    { keys: "[", label: t("Fold or unfold the sidebar"), run: fold },
    ...all.map((p) => ({ keys: p.keys, label: t("Go to {x}", { x: p.label }), run: () => nav(p.to) })),
  ]);

  const tab = "flex min-w-0 flex-1 flex-col items-center justify-center gap-0.5 text-micro font-medium";
  const tabLink = (p: Place) => (
    <Link key={p.to} to={p.to} aria-current={here === p ? "page" : undefined} className={clsx(tab, here === p ? "text-fg" : "text-mute")}>
      <span aria-hidden className={clsx("grid h-7 w-12 place-items-center rounded-full", here === p && "bg-fg/[.08]")}>{p.icon}</span><span className="max-w-full truncate px-0.5">{p.brief ?? p.label}</span>
    </Link>
  );
  const [home, tickets, tasks, ...rest] = main;
  const inMore = [...rest, settings];

  const loading = <div className="grid min-h-[60vh] place-items-center text-mute"><Spinner size={18} /></div>;
  return (
    // the bar at the bottom of phones: what floats or sticks to the bottom of a page keeps clear of it through --bottombar
    <div className={clsx("min-h-[100svh] bg-paper [--bottombar:calc(3.5rem+env(safe-area-inset-bottom))] [--spacing-topbar:3rem] lg:grid lg:[--bottombar:0px]",
      narrow ? "lg:grid-cols-[56px_minmax(0,1fr)]" : "lg:grid-cols-[224px_minmax(0,1fr)]")}>
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-[100] focus:rounded-lg focus:bg-ink focus:px-4 focus:py-2 focus:text-on-ink">{t("Skip to content")}</a>
      <aside className="sticky top-0 z-50 hidden h-[100svh] flex-col border-r border-line bg-paper p-2 lg:flex">
        {/* folded: the switcher keeps only its tile */}
        <div className={clsx(narrow && "[&>div>button]:justify-center [&>div>button]:border-0 [&>div>button]:bg-transparent [&>div>button]:px-0 [&>div>button>:not(:first-child)]:hidden")}><WorkspaceSwitcher /></div>
        <nav aria-label={t("Main")} className="min-h-0 flex-1 space-y-0.5 overflow-y-auto">{main.map((p) => <PlaceLink key={p.to} place={p} on={here === p} narrow={narrow} />)}</nav>
        <div className="space-y-1 border-t border-line pt-2"><PlaceLink place={settings} on={here === settings} narrow={narrow} /><UserMenu narrow={narrow} /></div>
      </aside>

      <div className="min-w-0 pb-[var(--bottombar)]">
        <header className="sticky top-0 z-40 flex h-topbar items-center gap-1 border-b border-line bg-paper px-2 lg:px-3">
          <span className="hidden lg:contents">
            <IconButton label={narrow ? t("Unfold the sidebar") : t("Fold the sidebar")} keys="[" onClick={fold}>
              <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} aria-hidden><rect x="3" y="4" width="18" height="16" rx="3" /><path d="M9 4v16" /></svg>
            </IconButton>
          </span>
          {here && <Link to={here.to} className="min-w-12 truncate rounded-md px-2 text-body font-medium text-mute hover:text-fg">{here.label}</Link>}
          <div className="ml-auto flex min-w-0 items-center gap-1">
            <div className="flex min-w-0 items-center gap-2 overflow-x-auto px-1 [scrollbar-width:none]">
              {FEATURES.filter((f) => f !== copilot && hasModule(me, f.module)).flatMap((f) => f.topbar ?? []).map((W, i) => <W key={i} />)}
            </div>
            <button type="button" onClick={() => setPalette(true)} className="hidden h-8 w-56 items-center gap-2 rounded-lg border border-line-strong bg-surface px-2.5 text-body text-mute hover:text-fg md:flex">
              <Search size={14} />{t("Search")}<span className="ml-auto" aria-hidden><Kbd keys="mod+k" /></span>
            </button>
            <span className="contents md:hidden"><IconButton label={t("Search")} onClick={() => setPalette(true)}><Search size={17} /></IconButton></span>
            <span className="hidden px-1 lg:block"><CreateMenu onTask={() => setTask(true)} align="end" className="btn btn-solid" button={<><Plus size={15} />{t("Create")}</>} /></span>
            {copilot.topbar!.map((W, i) => <W key={i} />)}
            <Notifications />
          </div>
        </header>
        <DeletionBanner />
        <main id="main" tabIndex={-1} className="outline-none">{/* the boundary keeps the sidebar and its shortcuts while a page loads for the first time */}
          {switching ? loading : <Suspense fallback={loading}><Outlet /></Suspense>}</main>
      </div>

      <nav aria-label={t("Main")} className="fixed inset-x-0 bottom-0 z-40 flex h-[var(--bottombar)] border-t border-line bg-paper pb-[env(safe-area-inset-bottom)] lg:hidden">
        {tabLink(home!)}{tabLink(tickets!)}
        <CreateMenu onTask={() => setTask(true)} className={clsx(tab, "text-mute")}
          button={<><span aria-hidden className="grid h-7 w-12 place-items-center rounded-full bg-ink text-on-ink"><Plus size={16} /></span>{t("Create")}</>} />
        {tabLink(tasks!)}
        <button type="button" onClick={() => setMore(true)} aria-haspopup="dialog" aria-expanded={more} className={clsx(tab, here && inMore.includes(here) ? "text-fg" : "text-mute")}>
          <span aria-hidden className={clsx("grid h-7 w-12 place-items-center rounded-full", here && inMore.includes(here) && "bg-fg/[.08]")}><Lines size={16} /></span>{t("More")}
        </button>
      </nav>
      <dialog ref={sheet} aria-label={t("More")} onClose={() => setMore(false)} onClick={(e) => { if (e.target === e.currentTarget) setMore(false); }}
        className="mx-0 mb-0 mt-auto max-h-[88dvh] w-full max-w-none overflow-y-auto rounded-t-xl border-t border-line-strong bg-raised p-0 text-fg backdrop:bg-[rgb(10_17_28/.45)] open:animate-rise lg:hidden">
        {more && (
          <div className="p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))]">
            <div className="flex items-start gap-2"><div className="min-w-0 flex-1"><WorkspaceSwitcher /></div><IconButton label={t("Close")} onClick={() => setMore(false)}><X size={16} /></IconButton></div>
            <nav aria-label={t("More")} className="grid grid-cols-2 gap-1 border-b border-line pb-3">{inMore.map((p) => <PlaceLink key={p.to} place={p} on={here === p} big />)}</nav>
            <div className="pt-3"><UserPanel onDone={() => setMore(false)} /></div>
          </div>
        )}
      </dialog>

      <Palette open={palette} onClose={() => setPalette(false)} onTask={() => setTask(true)} customers={customers} />
      <TaskDialog open={task} onClose={() => setTask(false)} />
      <ShortcutHelp />
    </div>
  );
}
