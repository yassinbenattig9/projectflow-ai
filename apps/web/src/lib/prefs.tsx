import { createContext, Fragment, useContext, useEffect, useState, type ReactNode } from "react";

export type Lang = "en" | "fr";
export type Theme = "light" | "dark";

const stored = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
const save = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } };

// Module-level so plain helpers (ago, duration, labels) translate without hooks; the provider remounts the page on change.
let lang: Lang = (stored("pf-lang") as Lang | null) ?? (navigator.language.toLowerCase().startsWith("fr") ? "fr" : "en");
export const getLang = () => lang;

/** The French strings, empty until loadFrench() is done: a large file that English readers shouldn't wait for (main.tsx loads it for them after the first screen). */
export let FR: Record<string, string> = {};
export const loadFrench = async () => { ({ FR } = await import("./fr")); };
/** Set the language without React (tests); in the app use usePrefs().setLang, which also re-renders. */
export function setLang(x: Lang) { lang = x; save("pf-lang", x); }
/** Locale for dates and numbers. */
export const locale = () => (lang === "fr" ? "fr-FR" : undefined);

/**
 * Translate an English UI string; `{name}` placeholders are filled from `vars`. Unknown strings fall back to English.
 * One English word, two French ones: add a context after ##, which English never shows. t("Open") → "Ouverts", t("Open##verb") → "Ouvrir".
 */
export function t(key: string, vars?: Record<string, string | number>) {
  const en = key.replace(/##.*$/s, "");
  const s = lang === "fr" ? FR[key] ?? FR[en] ?? en : en;
  return vars ? s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : s;
}

interface Prefs { lang: Lang; theme: Theme; setLang: (l: Lang) => void; setTheme: (t: Theme) => void }
const Ctx = createContext<Prefs>({ lang, theme: "light", setLang: () => {}, setTheme: () => {} });
export const usePrefs = () => useContext(Ctx);

export function PrefsProvider({ children }: { children: ReactNode }) {
  const [l, setL] = useState<Lang>(lang);
  // index.html sets the class before first paint (stored choice, else the system setting)
  const [theme, setTheme] = useState<Theme>(() => (document.documentElement.classList.contains("dark") ? "dark" : "light"));

  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme === "dark" ? "#0b131f" : "#f6f7f9");
    save("pf-theme", theme);
  }, [theme]);
  useEffect(() => {
    document.documentElement.lang = l;
    document.title = l === "fr" ? "ProjectFlow AI — Le service desk qui voit venir" : "ProjectFlow AI — The service desk that thinks ahead";
  }, [l]);

  const choose = (x: Lang) => {
    const apply = () => { setLang(x); setL(x); };
    if (x === "fr") void loadFrench().then(apply, () => {}); else apply(); // offline: stay in the current language
  };

  return <Ctx.Provider value={{ lang: l, theme, setLang: choose, setTheme }}><Fragment key={l}>{children}</Fragment></Ctx.Provider>;
}
