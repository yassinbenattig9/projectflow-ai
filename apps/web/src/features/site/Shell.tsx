import clsx from "clsx";
import type { ReactNode } from "react";
import { Logo, Menu, Moon, Sun } from "../../components/icons";
import { useSite, type Bi } from "./ctx";

// Theme, language and menu work without React: entry.ts listens for data-lang and data-theme-toggle, the menu is a <details>.

const NAV: { id: string; label: Bi }[] = [
  { id: "pricing", label: { en: "Pricing", fr: "Tarifs" } },
  { id: "security", label: { en: "Security", fr: "Sécurité" } },
  { id: "help", label: { en: "Help", fr: "Aide" } },
];
const SIGN_IN: Bi = { en: "Sign in", fr: "Se connecter" };
export const START: Bi = { en: "Start free", fr: "Essayer gratuitement" };

export const Brand = () => {
  const { to } = useSite();
  return <a href={to("home")} className="inline-flex shrink-0 items-center gap-2 text-[16px] font-semibold tracking-[-0.03em]"><Logo size={22} />ProjectFlow</a>;
};

export function ThemeAndLang() {
  const { l, lang, page } = useSite();
  const label = l({ en: "Switch between light and dark theme", fr: "Basculer entre thème clair et thème sombre" });
  return (
    <div className="flex items-center gap-1">
      <button type="button" data-theme-toggle className="btn btn-quiet btn-sm !px-2" aria-label={label} title={label}>
        <Moon size={15} className="[html.dark_&]:hidden" /><Sun size={15} className="hidden [html.dark_&]:block" />
      </button>
      <nav className="flex rounded-full border border-line p-0.5" aria-label={l({ en: "Language", fr: "Langue" })}>
        {(["en", "fr"] as const).map((x) => (
          <a key={x} href={page[x]} hrefLang={x} lang={x} data-lang={x} aria-current={x === lang ? "true" : undefined}
            className={clsx("rounded-full px-2 py-0.5 text-[11.5px] font-semibold uppercase", x === lang ? "bg-ink text-on-ink" : "text-mute hover:text-fg")}>
            <span aria-hidden="true">{x}</span><span className="sr-only">{x === "en" ? "English" : "Français"}</span>
          </a>
        ))}
      </nav>
    </div>
  );
}

export const SignIn = ({ className }: { className?: string }) => {
  const { l, lang } = useSite();
  return <a href="/login" data-lang={lang} className={clsx("btn btn-ghost btn-sm", className)}>{l(SIGN_IN)}</a>;
};
/** The one main action of the public site. */
export const Start = ({ className, small, children }: { className?: string; small?: boolean; children?: ReactNode }) => {
  const { l, lang } = useSite();
  return <a href="/signup" data-lang={lang} className={clsx("btn btn-rose", small ? "btn-sm" : "h-11 px-5", className)}>{l(START)}{children}</a>;
};
export const NavLinks = () => {
  const { l, to, page } = useSite();
  return NAV.map((x) => (
    <a key={x.id} href={to(x.id)} aria-current={page.id === x.id ? "page" : undefined}
      className="whitespace-nowrap text-[14px] text-mute hover:text-fg aria-[current=page]:text-fg">{l(x.label)}</a>
  ));
};

/** Phone menu: what the header has no room for. */
export function MobileMenu() {
  const { l } = useSite();
  return (
    <details className="group relative md:hidden">
      <summary className="btn btn-ghost btn-sm !size-9 list-none !p-0 [&::-webkit-details-marker]:hidden" aria-label={l({ en: "Menu", fr: "Menu" })}><Menu size={17} /></summary>
      <div className="absolute right-0 top-11 z-30 w-64 rounded-2xl border border-line-strong bg-surface p-4 shadow-[0_16px_40px_-12px_rgb(14_26_43/.35)]">
        <nav className="flex flex-col gap-3 [&>a]:text-[16px] [&>a]:text-fg" aria-label={l({ en: "Site", fr: "Site" })}><NavLinks /></nav>
        <div className="mt-4 flex items-center justify-between border-t border-line pt-4"><SignIn /><ThemeAndLang /></div>
      </div>
    </details>
  );
}

function Header() {
  const { l } = useSite();
  return (
    <header className="border-b border-line">
      <div className="mx-auto flex max-w-[1240px] items-center gap-3 px-5 py-4 md:gap-8 md:px-12">
        <Brand />
        <nav className="hidden flex-1 gap-6 md:flex" aria-label={l({ en: "Site", fr: "Site" })}><NavLinks /></nav>
        <div className="ml-auto flex items-center gap-2 md:ml-0">
          <div className="hidden items-center gap-3 md:flex"><ThemeAndLang /><SignIn /></div>
          <Start small /><MobileMenu />
        </div>
      </div>
    </header>
  );
}

export function Footer() {
  const { l, lang, to } = useSite();
  const groups: { title: Bi; links: { id: string; label: Bi }[] }[] = [
    { title: { en: "Product", fr: "Produit" }, links: [...NAV, { id: "changelog", label: { en: "Changelog", fr: "Nouveautés" } }] },
    { title: { en: "Contact", fr: "Contact" }, links: [{ id: "contact", label: { en: "Contact us", fr: "Nous contacter" } }, { id: "status", label: { en: "Service status", fr: "État du service" } }] },
    { title: { en: "Legal", fr: "Juridique" }, links: [
      { id: "legal", label: { en: "Legal notice", fr: "Mentions légales" } }, { id: "terms", label: { en: "Terms of sale and use", fr: "CGV et CGU" } },
      { id: "privacy", label: { en: "Privacy", fr: "Confidentialité" } }, { id: "dpa", label: { en: "Data processing (DPA)", fr: "Sous-traitance des données (DPA)" } },
      { id: "cookies", label: { en: "Cookies", fr: "Cookies" } },
    ] },
  ];
  return (
    <footer className="border-t border-line">
      <div className="mx-auto grid max-w-[1240px] gap-10 px-5 py-12 text-[14px] sm:grid-cols-2 md:grid-cols-[1.4fr_1fr_1fr_1.4fr] md:px-12">
        <div>
          <Brand />
          <p className="mt-3 max-w-[28ch] text-mute">{l({ en: "Requests, projects and hours in one workspace. Published by a company registered in France.", fr: "Demandes, projets et temps passé dans un même espace. Édité par une société immatriculée en France." })}</p>
        </div>
        {groups.map((g) => (
          <nav key={g.title.en} aria-label={l(g.title)}>
            <h2 className="!tracking-normal text-[13px] font-semibold">{l(g.title)}</h2>
            <ul className="mt-3 space-y-2.5 text-mute">
              {g.links.map((x) => <li key={x.id}><a className="hover:text-fg" href={to(x.id)}>{l(x.label)}</a></li>)}
              {g.links === groups[0]!.links && <li><a className="hover:text-fg" href="/developers" data-lang={lang}>{l({ en: "API reference", fr: "Documentation de l'API" })}</a></li>}
            </ul>
          </nav>
        ))}
      </div>
    </footer>
  );
}

const skip: Bi = { en: "Skip to content", fr: "Aller au contenu" };
export const Skip = () => {
  const { l } = useSite();
  return <a href="#main" className="btn btn-solid btn-sm sr-only focus:not-sr-only focus:!absolute focus:left-3 focus:top-3 focus:z-50">{l(skip)}</a>;
};

/** Frame of every public page but the landing, which has its own split header. */
export function SitePage({ children, narrow }: { children: ReactNode; narrow?: boolean }) {
  return (
    <div className="flex min-h-[100svh] flex-col bg-paper">
      <Skip />
      <Header />
      <main id="main" className={clsx("mx-auto w-full flex-1 px-5 py-14 md:px-12 md:py-20", narrow ? "max-w-[820px]" : "max-w-[1240px]")}>{children}</main>
      <Footer />
    </div>
  );
}

/** Page title: plain words, one accented phrase at most. */
export function Title({ title, accent, children }: { title: string; accent?: string; children?: ReactNode }) {
  return (
    <header className="max-w-[760px]">
      <h1 className="text-[clamp(34px,4.4vw,56px)] font-medium leading-[1.05] !tracking-[-0.04em]">{title}{accent && <> <em className="serif-em text-rose-ink">{accent}</em></>}</h1>
      {children && <div className="mt-4 text-[17px] leading-relaxed text-mute">{children}</div>}
    </header>
  );
}
