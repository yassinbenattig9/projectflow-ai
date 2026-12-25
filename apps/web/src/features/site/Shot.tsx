import { useSite } from "./ctx";

/** Real screens with the demo data, 1280 x 800 at 1.5x: shots/<name>-<lang>-<light|dark>.webp. scripts/shots.mjs takes them again. */
const SHOTS = import.meta.glob<string>("./shots/*.webp", { eager: true, query: "?url", import: "default" });

export function Shot({ name, alt }: { name: string; alt: string }) {
  const { lang } = useSite();
  // The hidden theme's picture is display:none + lazy, so the browser never downloads it.
  return (
    <div className="overflow-hidden rounded-xl border border-line-strong bg-surface shadow-[0_24px_60px_-30px_rgb(14_26_43/.35)]">
      {(["light", "dark"] as const).map((theme) => (
        <img key={theme} src={SHOTS[`./shots/${name}-${lang}-${theme}.webp`]} alt={alt} width={1280} height={800} loading="lazy" decoding="async"
          className={theme === "light" ? "block h-auto w-full [html.dark_&]:hidden" : "hidden h-auto w-full [html.dark_&]:block"} />
      ))}
    </div>
  );
}
