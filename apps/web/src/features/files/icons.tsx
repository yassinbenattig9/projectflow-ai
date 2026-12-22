import type { SVGProps } from "react";
import type { Kind } from "./lib";

type P = SVGProps<SVGSVGElement> & { size?: number };
const base = ({ size = 16, ...p }: P) => ({
  width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor",
  strokeWidth: 1.7, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, "aria-hidden": true, ...p,
});
const sheet = "M6 3h8l5 5v12a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z";

export const Paperclip = (p: P) => <svg {...base(p)}><path d="m20 11.5-8.1 8.1a5 5 0 0 1-7.1-7.1l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7l-8.5 8.5a1.7 1.7 0 0 1-2.4-2.4L15 7" /></svg>;
export const Upload = (p: P) => <svg {...base(p)}><path d="M12 16V4M7 9l5-5 5 5" /><path d="M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" /></svg>;
export const Download = (p: P) => <svg {...base(p)}><path d="M12 4v12M7 11l5 5 5-5" /><path d="M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" /></svg>;
export const Pages = (p: P) => <svg {...base(p)}><path d={sheet} /><path d="M14 3v5h5M8.5 13h7M8.5 17h5" /></svg>;
export const Chevron = ({ dir = "right", ...p }: P & { dir?: "left" | "right" }) => <svg {...base(p)}><path d={dir === "right" ? "m9 6 6 6-6 6" : "m15 6-6 6 6 6"} /></svg>;

/** One outline per kind, so a list reads by shape as well as by name. */
export function KindIcon({ kind, ...p }: P & { kind: Kind }) {
  switch (kind) {
    case "image": return <svg {...base(p)}><rect x="3.5" y="4.5" width="17" height="15" rx="2.5" /><circle cx="9" cy="10" r="1.6" /><path d="m4 17 5-4.5 4 3.5 2.5-2 4.5 3.5" /></svg>;
    case "pdf": return <svg {...base(p)}><path d={sheet} /><path d="M14 3v5h5" /><path d="M8.5 17v-4h1.3a1.2 1.2 0 0 1 0 2.4H8.5" /></svg>;
    case "sheet": return <svg {...base(p)}><path d={sheet} /><path d="M14 3v5h5M8 12h8M8 16h8M12 12v6" /></svg>;
    case "slides": return <svg {...base(p)}><path d={sheet} /><path d="M14 3v5h5" /><rect x="8" y="12" width="8" height="5" rx="1" /></svg>;
    case "archive": return <svg {...base(p)}><path d={sheet} /><path d="M14 3v5h5M10 5h1M10 8h1M10 11h1M9.5 14h2v3h-2z" /></svg>;
    case "doc": return <svg {...base(p)}><path d={sheet} /><path d="M14 3v5h5M8.5 12.5h7M8.5 15.5h7M8.5 18.5h4" /></svg>;
    default: return <svg {...base(p)}><path d={sheet} /><path d="M14 3v5h5M8.5 13h7M8.5 17h5" /></svg>;
  }
}
