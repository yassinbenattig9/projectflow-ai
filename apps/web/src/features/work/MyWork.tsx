import { Navigate, useLocation } from "react-router-dom";

/** My work is part of Home now. Old links and bookmarks still arrive here, `?task=` included. */
export default function MyWork() {
  return <Navigate to={{ pathname: "/app", search: useLocation().search }} replace />;
}
