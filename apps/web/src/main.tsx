import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode, Suspense, lazy, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { Spinner, ToastProvider } from "./components/ui";
import { FEATURES } from "./features/registry";
import { PrefsProvider, t } from "./lib/prefs";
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

const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 15_000, refetchOnWindowFocus: false, retry: 1 } } });

const Loading = () => <div className="grid min-h-[60vh] place-items-center text-mute"><Spinner size={18} /></div>;

function RequireAuth({ children }: { children: ReactNode }) {
  const { session, ready, me, loadError } = useSession();
  const loc = useLocation();
  if (!ready) return <Loading />;
  if (!session) return <Navigate to="/login" replace state={{ from: loc.pathname }} />;
  if (loadError) return <div className="grid min-h-[60vh] place-items-center px-6 text-center text-mute">{t("We couldn't load your workspace. Check your connection and reload the page.")}</div>;
  if (!me) return <div className="grid min-h-[60vh] place-items-center px-6 text-center text-mute">{t("Your account isn't part of an organization yet. Ask an admin to invite you.")}</div>;
  return <>{children}</>;
}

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
                  {FEATURES.flatMap((f) => f.routes ?? []).map((r) => <Route key={r.path} path={r.path} element={r.element} />)}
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
