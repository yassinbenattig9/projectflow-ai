import { Component, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { t } from "../lib/prefs";

const ENDPOINT = import.meta.env.VITE_ERROR_ENDPOINT as string | undefined;

/** POSTs the crash to VITE_ERROR_ENDPOINT when set. No user data: the URL drops query and hash (search terms, ids in filters). */
export function reportError(error: Error) {
  if (!ENDPOINT) return;
  const body = JSON.stringify({
    message: String(error.message).slice(0, 1000),
    stack: String(error.stack ?? "").slice(0, 4000),
    url: location.origin + location.pathname,
    release: import.meta.env.VITE_RELEASE ?? "dev",
  });
  // keepalive: the report still goes out if the user reloads straight away; never let reporting throw
  fetch(ENDPOINT, { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: true, credentials: "omit" }).catch(() => {});
}

/** Catches render errors so one broken screen never blanks the whole app. Resets when the route changes. */
class Boundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  componentDidCatch(error: Error) { console.error(error); reportError(error); }
  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    // after a deploy, old pages ask for chunks that no longer exist: a reload fixes it
    const stale = /dynamically imported module|Loading chunk|Importing a module script failed/i.test(error.message);
    return (
      <div role="alert" className="mx-auto grid min-h-[60svh] max-w-md place-content-center gap-4 px-6 text-center">
        <p className="eyebrow">{t("Something went wrong")}</p>
        <h1 className="text-[26px] font-medium tracking-[-0.03em]">
          {stale ? t("A new version is available.") : t("This screen couldn't load.")}
        </h1>
        <p className="text-[14.5px] text-mute">
          {stale ? t("Reload to get the latest version.") : t("Your data is safe. Reload the page, or go back and try again.")}
        </p>
        <div className="flex justify-center gap-2">
          <button className="btn btn-solid" onClick={() => location.reload()}>{t("Reload")}</button>
          <a className="btn btn-ghost" href="/app">{t("Back to overview")}</a>
        </div>
      </div>
    );
  }
}

export function ErrorBoundary({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  return <Boundary key={pathname}>{children}</Boundary>;
}
