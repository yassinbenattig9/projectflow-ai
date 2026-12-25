import { RequesterHome } from "../../features/home/RequesterHome";
import { StaffHome } from "../../features/home/StaffHome";
import { TaskDrawerHost } from "../../features/work/TaskDrawer";
import { useMe } from "../../lib/session";

/** Home: what needs me, then what comes next. */
export default function Dashboard() {
  const me = useMe();
  return <>{me.isStaff ? <StaffHome /> : <RequesterHome />}<TaskDrawerHost /></>;
}
