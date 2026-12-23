import { createElement, lazy, Suspense, type ComponentType, type ReactNode } from "react";
import { Spinner } from "../components/ui";

/**
 * A page, panel or top-bar widget whose code loads on first render instead of at startup.
 * Manifests stay eager (so nav, ⌘K and routes are known up front); everything they point to goes through this.
 *   const Page = lazyPage(() => import("./Page"));
 *   const Named = lazyPage(() => import("./Pages").then((m) => ({ default: m.Named })));
 * Same signature as React.lazy; `fallback` defaults to a spinner (pass null for panels and top-bar widgets).
 */
export function lazyPage<T extends ComponentType<any>>(load: () => Promise<{ default: T }>, fallback: ReactNode = loading()): T {
  const C = lazy(load) as unknown as ComponentType<object>;
  return ((props: object) => createElement(Suspense, { fallback }, createElement(C, props))) as T;
}
function loading() { return createElement("div", { className: "grid h-40 place-items-center text-mute" }, createElement(Spinner)); }
