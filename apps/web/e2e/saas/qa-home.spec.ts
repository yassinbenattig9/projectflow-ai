// Home: every number opens a list with the same count, per role; a failed request never reads as "all clear";
// an empty workspace and the first-ten-minutes checklist.
import { expect, test, type Page } from "@playwright/test";
import { day, world, type World } from "./qa-seed";
import { newWorkspace, ok, open, runId, service, settled, watch, type User } from "./util";

let w: World;
test.beforeAll(async () => {
  test.setTimeout(90_000);
  w = await world();
  const past = new Date(Date.now() - 3 * 3600_000).toISOString(), soon = new Date(Date.now() + 120_000).toISOString();
  const ticket = async (title: string, patch: Record<string, unknown>) => {
    const t = await ok(w.requester.db.from("tickets").insert({ org_id: w.ws.orgId, requester_id: w.requester.id, title, description: "Home counts" }).select("id").single()) as { id: string };
    await ok(service.from("tickets").update(patch).eq("id", t.id));
    return t.id;
  };
  for (const who of [w.admin, w.manager, w.agent]) {
    await ticket(`Late for ${who.name}`, { assignee_id: who.id, status: "assigned", resolution_due: past });
    await ticket(`Due today for ${who.name}`, { assignee_id: who.id, status: "assigned", resolution_due: soon });
    const task = await ok(w.admin.db.from("tasks").insert({ org_id: w.ws.orgId, created_by: w.admin.id, title: `Overdue task of ${who.name}`, due_date: day(-2) }).select("id").single()) as { id: string };
    await ok(w.admin.db.rpc("assign_tasks", { p_tasks: [task.id], p_user: who.id }));
  }
  const loose = await ticket("Late and nobody's", { resolution_due: past });
  await ok(w.admin.db.rpc("tickets_bulk", { p_ids: [loose], p_patch: { assignee_id: null } }));
  await ok(w.admin.db.rpc("request_approval", { p_ticket: w.ticketIds[1]!, p_approvers: [w.manager.id] }));
});

/** Rows of the list a tile leads to. */
async function listed(page: Page, label: string) {
  await settled(page);
  if (label === "To approve") return Number((await page.getByText(/To decide\s*·\s*\d+/).innerText()).match(/\d+/)![0]);
  return page.getByRole("table").locator("tbody tr").filter({ has: page.getByRole("checkbox") }).count();
}

for (const role of ["admin", "manager", "agent"] as const) {
  test(`${role}: each number on Home matches its list`, async ({ page }) => {
    test.setTimeout(90_000);
    const problems = watch(page);
    await open(page, w[role] as User);
    await settled(page);
    const tiles = page.locator("main a.card").filter({ has: page.locator(".text-title") });
    const seen = await tiles.evaluateAll((els) => els.map((e) => ({ href: e.getAttribute("href")!, n: Number(e.children[0]!.textContent), label: e.children[1]!.textContent! })));
    expect(seen.map((s) => s.label)).toContain("My late tickets");
    const wrong: string[] = [];
    for (const s of seen) {
      await page.goto(s.href);
      const got = await listed(page, s.label);
      if (got !== s.n) wrong.push(`${s.label}: Home says ${s.n}, ${s.href} lists ${got}`);
    }
    expect(wrong).toEqual([]);
    expect(problems).toEqual([]);
  });
}

test("requester: Home shows their own open requests only", async ({ page }) => {
  const problems = watch(page);
  await open(page, w.requester);
  await settled(page);
  const block = page.getByRole("region", { name: "My open requests" });
  const open_ = await ok(service.from("tickets").select("id").eq("org_id", w.ws.orgId).eq("requester_id", w.requester.id).in("status", ["new", "queued", "assigned", "in_progress", "pending_user", "resolved"]));
  await expect(block.getByRole("listitem")).toHaveCount((open_ as unknown[]).length);
  await block.getByRole("link", { name: "All my requests" }).click();
  await settled(page);
  await expect(page.getByRole("table").locator("tbody tr")).toHaveCount((open_ as unknown[]).length);
  expect(problems).toEqual([]);
});

for (const role of ["admin", "requester"] as const) {
  test(`${role}: a failed request never looks like all clear`, async ({ page }) => {
    await page.route(/\/rest\/v1\/(tickets|rpc\/dashboard_stats|ticket_events)/, (r) => r.fulfill({ status: 500, contentType: "application/json", body: '{"message":"boom"}' }));
    await open(page, w[role] as User);
    await expect(page.getByRole("alert").first()).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(/Nothing needs you|Nothing is late|Nothing else is assigned|You have no open request/)).toHaveCount(0);
  });
}

test("an empty workspace says what to do, and the checklist ticks itself off", async ({ page }) => {
  test.setTimeout(60_000);
  const ws = await newWorkspace();
  const problems = watch(page);
  await open(page, ws.admin);
  await settled(page);
  const list = page.getByRole("region", { name: "Your first 10 minutes" });
  await expect(list).toContainText("0 of 5 done");
  await expect(page.getByText("Nothing needs you.")).toBeVisible();
  await ok(ws.admin.db.from("invitations").insert({ org_id: ws.orgId, email: `e2e-${runId()}@example.test`, role: "agent" }));
  await ok(ws.admin.db.from("tickets").insert({ org_id: ws.orgId, requester_id: ws.admin.id, title: "My first ticket", description: "Checklist" }));
  await page.reload();
  await expect(list).toContainText("2 of 5 done");
  expect(problems).toEqual([]);
});
