import { useEffect, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { Empty, PrefsSwitch, QueryError, Spinner } from "../../components/ui";
import { t } from "../../lib/prefs";
import { getKey, onAccent, usePortal, type Portal, type PortalError } from "./api";

/** Where people report a portal that pretends to be somebody else. No address set: no link. */
const REPORT = import.meta.env.VITE_ABUSE_EMAIL as string | undefined;

/** The workspace's own header and colour around every public page. `embed`: inside the website widget. */
export function Shell({ slug, embed, title, children }: { slug: string; embed?: boolean; title?: string; children: (p: Portal) => ReactNode }) {
  const { data: p, error, isPending, refetch } = usePortal(slug);
  useEffect(() => { if (p) document.title = title ? `${title} · ${p.name}` : p.name; }, [p, title]);
  useEffect(() => {
    if (!embed) return;
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") window.parent.postMessage("pf-widget:close", "*"); };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [embed]);
  if (isPending) return <div className="grid min-h-svh place-items-center text-mute"><Spinner size={18} /></div>;
  if (!p) return (
    <main className="mx-auto max-w-lg px-4 py-16">
      {(error as PortalError).status === 404 ? <Empty title={t("This page is not available")}>{t("Check the address, or contact the company you were trying to reach.")}</Empty> : <QueryError error={error} onRetry={() => refetch()} />}
    </main>
  );
  return (
    <div className="flex min-h-svh flex-col" style={{ "--accent": p.accent, "--on-accent": onAccent(p.accent) } as React.CSSProperties}>
      <header className="border-b border-line bg-surface" style={{ borderTop: `4px solid ${p.accent}` }}>
        <div className="mx-auto flex max-w-3xl flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
          {embed ? <Brand p={p} /> : <Link to={`/p/${slug}`} className="mr-auto min-w-0"><Brand p={p} /></Link>}
          {!embed && <Link to={`/p/${slug}/requests`} className="btn btn-ghost">{getKey(slug) ? t("My requests") : t("Follow a request")}</Link>}
          <PrefsSwitch className={embed ? "ml-auto" : undefined} />
        </div>
      </header>
      <main className={`mx-auto w-full max-w-3xl flex-1 px-4 ${embed ? "py-5" : "py-8 md:py-12"}`}>{children(p)}</main>
      {(!p.branding || REPORT) && <footer className="flex flex-wrap justify-center gap-x-5 gap-y-1 px-4 py-5 text-[12px] text-mute">
        {!p.branding && <a href="/" target="_blank" rel="noopener" className="hover:underline">{t("Powered by ProjectFlow")}</a>}
        {REPORT && <a href={`mailto:${REPORT}?subject=${encodeURIComponent(t("Report of the page {url}", { url: `${location.origin}/p/${slug}` }))}`} className="hover:underline">{t("Report this page")}</a>}
      </footer>}
    </div>
  );
}
const Brand = ({ p }: { p: Portal }) => (
  <span className="flex min-w-0 items-center gap-2.5">{p.logo && <img src={p.logo} alt="" className="h-8 max-w-[140px] object-contain" />}<span className="truncate text-[16px] font-semibold">{p.name}</span></span>
);
export const accentBtn = "btn h-11 bg-[var(--accent)] text-[var(--on-accent)] hover:opacity-90";
