// QA-B's workspace with something on every screen: own users only, never the seeded Atlas data.
import { builtIns } from "../../src/features/work/templates";
import { addMember, newWorkspace, ok, runId, service, type User, type Workspace } from "./util";

export const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

export interface World { ws: Workspace; admin: User; manager: User; agent: User; requester: User; projectId: string; ticketIds: string[]; articleSlug: string }

export async function world(): Promise<World> {
  const ws = await newWorkspace();
  const manager = await addMember(ws, "manager", `Manon Manager ${runId()}`);
  const agent = await addMember(ws, "agent", `Agathe Agent ${runId()}`);
  const requester = await addMember(ws, "requester", `Remi Requester ${runId()}`);
  const template = builtIns("en")[0]!;
  const projectId = await ok(ws.admin.db.rpc("project_create", {
    p_org: ws.orgId, p_title: "Laptop rollout for the Lyon office", p_start: day(-7), p_body: template.body,
    p_roles: { "Project lead": manager.id, IT: agent.id },
  })) as string;
  const ticketIds: string[] = [];
  for (const [title, priority, who] of [
    ["The VPN drops every ten minutes", "critical", agent.id],
    ["Cannot print from the second floor", "normal", null],
    ["Accès à la messagerie partagée refusé", "high", manager.id],
  ] as const) {
    const t = await ok(requester.db.from("tickets").insert({ org_id: ws.orgId, requester_id: requester.id, title, priority, description: `${title}. It started this morning.` }).select("id").single()) as { id: string };
    if (who) await ok(service.from("tickets").update({ assignee_id: who, status: "assigned" }).eq("id", t.id));
    ticketIds.push(t.id);
  }
  const { slug: articleSlug } = await ok(ws.admin.db.from("kb_articles").insert({ org_id: ws.orgId, title: "Fixing the VPN", summary: "Reconnect and check the certificate.", body: "## Steps\n\n1. Disconnect.\n2. Reconnect.", status: "published" }).select("slug").single()) as { slug: string };
  return { ws, admin: ws.admin, manager, agent, requester, projectId, ticketIds, articleSlug };
}
