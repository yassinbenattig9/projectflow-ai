import { QueryClient, QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import { Fragment, StrictMode, Suspense, lazy, useEffect, useRef, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Navigate, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { Spinner, ToastProvider, useToast } from "./components/ui";
import { ModuleGate } from "./features/ModuleGate";
import { FEATURES } from "./features/registry";
import { SecurityGate } from "./features/security/Gate";
import { PrefsProvider, getLang, loadFrench, t } from "./lib/prefs";
import { SessionProvider, useSession } from "./lib/session";
import "./styles.css";

const Login = lazy(() => import("./pages/Login"));
const Layout = lazy(() => import("./pages/app/Layout"));
const Dashboard = lazy(() => import("./pages/app/Dashboard"));
const Tickets = lazy(() => import("./pages/app/Tickets"));
const TicketNew = lazy(() => import("./pages/app/TicketNew"));
const TicketDetail = lazy(() => import("./pages/app/TicketDetail"));
const Board = lazy(() => import("./pages/app/Board"));
const Projects = lazy(() => import("./pages/app/Projects"));
const ProjectNew = lazy(() => import("./pages/app/Projects").then((m) => ({ default: m.ProjectNew })));
const ProjectDetail = lazy(() => import("./pages/app/ProjectDetail"));

const Landing = lazy(() => import("./pages/Landing"));
const NoAccess = lazy(() => import("./features/workspaces/NoAccess"));

const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 15_000, refetchOnWindowFocus: false, retry: 1 } } });

const Loading = () => <div className="grid min-h-[60vh] place-items-center text-mute"><Spinner size={18} /></div>;

function RequireAuth({ children }: { children: ReactNode }) {
  const { session, ready, me, workspaces, lostAccess, loadError } = useSession();
  const loc = useLocation(), nav = useNavigate();
  const qc = useQueryClient(), toast = useToast();
  const orgId = me?.membership.org_id, orgName = me?.orgName;
  const last = useRef<{ id: string; name: string } | null>(null);
  useEffect(() => {
    const was = last.current;
    if (!orgId) return;
    last.current = { id: orgId, name: orgName! };
    if (!was || was.id === orgId) return;
    // The page of the old workspace is gone (key below) and took its realtime channels along: drop what it had loaded.
    qc.removeQueries({ type: "inactive" });
    if (!workspaces.some((w) => w.org_id === was.id)) {
      toast(t("You no longer have access to {old}. You're now in {name}.", { old: was.name, name: orgName! }), "bad");
      nav("/app", { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orgId]);
  if (!ready) return <Loading />;
  if (!session) return <Navigate to="/login" replace state={{ from: loc.pathname + loc.search }} />;
  if (loadError) return <SecurityGate><div className="grid min-h-[60vh] place-items-center px-6 text-center text-mute">{t("We couldn't load your workspace. Check your connection and reload the page.")}</div></SecurityGate>;
  if (!me) return <SecurityGate><NoAccess lost={lostAccess} /></SecurityGate>;
  return <SecurityGate><Fragment key={orgId}>{children}</Fragment></SecurityGate>; // nothing on screen survives a change of workspace
}

// French readers wait for their strings; the others get them after the first screen (they also tell which server messages are ours)
const french = loadFrench().catch((e: unknown) => console.error(e));
if (getLang() === "fr") await french;
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <SessionProvider>
        <ToastProvider>
          <BrowserRouter>
            <PrefsProvider>
            <ErrorBoundary>
            <Suspense fallback={<Loading />}>
              <Routes>
                <Route path="/" element={<Landing />} />
                <Route path="/login" element={<Login />} />
                {FEATURES.flatMap((f) => f.publicRoutes ?? []).map((r) => <Route key={r.path} path={`/${r.path}`} element={r.element} />)}
                <Route path="/app" element={<RequireAuth><Layout /></RequireAuth>}>
                  <Route index element={<Dashboard />} />
                  <Route path="tickets" element={<Tickets />} />
                  <Route path="tickets/new" element={<TicketNew />} />
                  <Route path="tickets/:id" element={<TicketDetail />} />
                  <Route path="board" element={<Board />} />
                  <Route path="projects" element={<Projects />} />
                  <Route path="projects/new" element={<ProjectNew />} />
                  <Route path="projects/:id" element={<ProjectDetail />} />
                  {FEATURES.flatMap((f) => (f.routes ?? []).map((r) => <Route key={r.path} path={r.path} element={f.module ? <ModuleGate module={f.module}>{r.element}</ModuleGate> : r.element} />))}
                  <Route path="*" element={<Navigate to="/app" replace />} />
                </Route>
                <Route path="*" element={<Navigate to="/" replace />} />
              </Routes>
            </Suspense>
            </ErrorBoundary>
            </PrefsProvider>
          </BrowserRouter>
        </ToastProvider>
      </SessionProvider>
    </QueryClientProvider>
  </StrictMode>,
);
