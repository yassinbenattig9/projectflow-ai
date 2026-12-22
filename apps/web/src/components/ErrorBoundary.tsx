import { Component, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { t } from "../lib/prefs";

/** Catches render errors so one broken screen never blanks the whole app. Resets when the route changes. */
class Boundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  componentDidCatch(error: Error) { console.error(error); }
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
