import { expect, test, type Page } from "@playwright/test";
import { addMember, newUser, newWorkspace, ok, open, service, settled, totp, watch } from "./util";

const ALL = ["kb", "time", "reports", "portal", "automations", "ai", "email", "integrations", "import"];
const shot = (page: Page, name: string) => (process.env.SHOTS ? page.screenshot({ path: `${process.env.SHOTS}/${name}.png` }) : undefined);

test("a super admin needs a second step, then governs a company's modules, trial and access", async ({ page, browser }) => {
  test.setTimeout(120_000);
  const operator = await newUser("Olga Operator"), ws = await newWorkspace(), person = await addMember(ws, "agent");
  await open(page, ws.admin, "/platform");
  await expect(page).toHaveURL(/\/app/); // not for a company's own admin

  await ok(service.from("platform_admins").insert({ user_id: operator.id }).select());
  await open(page, operator, "/platform");
  await expect(page.getByRole("heading", { name: "Set up two-step verification" })).toBeVisible();
  await page.getByLabel("2. Enter the code it shows").fill(totp((await page.locator("code").first().innerText()).replace(/\s/g, "")));
  await page.getByRole("button", { name: "Turn on two-step verification" }).click();
  await page.getByLabel("I saved these codes").check();
  await page.getByRole("button", { name: "Finish" }).click();

  await expect(page.getByRole("heading", { name: "Companies" })).toBeVisible();
  await settled(page); await shot(page, "list");
  await page.getByLabel("Search companies").fill(ws.name);
  await page.getByRole("button", { name: ws.name }).click();
  const dialog = page.getByRole("dialog", { name: ws.name });
  await expect(dialog.getByText("2 of 11")).toBeVisible();
  await shot(page, "dialog");
  await dialog.getByLabel("People at most").fill("2");
  await dialog.getByRole("button", { name: "Save the trial" }).click();
  await expect(dialog.getByText("2 of 2")).toBeVisible();
  await dialog.getByRole("switch", { name: /Knowledge base/ }).uncheck({ force: true });
  await dialog.getByRole("button", { name: "Save modules" }).click();
  await expect(dialog.getByText("Modules off: Knowledge base")).toBeVisible();

  const theirs = await (await browser.newContext({ baseURL: test.info().project.use.baseURL, locale: "en-US" })).newPage();
  await open(theirs, ws.admin, "/app/kb");
  await expect(theirs.getByText(/switched off for/)).toBeVisible();
  await expect(theirs.getByRole("navigation", { name: "Main" }).first().getByRole("link", { name: "Knowledge" })).toHaveCount(0);
  await shot(theirs, "module-off");
  const { error } = await ws.admin.db.from("invitations").insert({ org_id: ws.orgId, email: "third@example.test", role: "requester" });
  expect(error?.message).toContain("limited to 2 people");
  await theirs.goto("/app/settings/plan");
  await expect(theirs.getByText("People during the trial")).toBeVisible();

  await dialog.getByLabel("Reason (optional)").fill("Invoice 12 is unpaid");
  await dialog.getByRole("button", { name: "Suspend the company" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Suspend the company" }).click();
  await expect(dialog.getByText(/^Suspended on/)).toBeVisible();
  await shot(page, "suspended");
  await open(theirs, person, "/app");
  await expect(theirs.getByRole("heading", { name: `${ws.name} is suspended` })).toBeVisible();
  await expect(theirs.getByText("Invoice 12 is unpaid")).toBeVisible();
  await shot(theirs, "locked");
  await dialog.getByRole("button", { name: "Reopen the company" }).click();
  await expect(dialog.getByRole("button", { name: "Suspend the company" })).toBeVisible();
  await theirs.goto("/app");
  await expect(theirs.getByRole("link", { name: "Tickets", exact: true }).first()).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await shot(page, "dialog-phone");
  await dialog.getByRole("button", { name: "Close" }).click();
  await shot(page, "list-phone");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test("with every module off, the rest of the app works without an error", async ({ page }) => {
  test.setTimeout(120_000);
  const ws = await newWorkspace(), requester = await addMember(ws, "requester");
  const [ticket, task, project] = await Promise.all([
    ok(ws.admin.db.from("tickets").insert({ org_id: ws.orgId, requester_id: ws.admin.id, title: "Printer jams", description: "Every second page" }).select("id").single()),
    ok(ws.admin.db.from("tasks").insert({ org_id: ws.orgId, title: "Order toner", created_by: ws.admin.id }).select("id").single()),
    ok(ws.admin.db.from("projects").insert({ org_id: ws.orgId, owner_id: ws.admin.id, title: "New office", description: "Move the team to the second floor before spring." }).select("id").single()),
  ]);
  await ok(service.from("organizations").update({ modules_off: ALL }).eq("id", ws.orgId).select("id"));
  const problems = watch(page);
  await open(page, ws.admin);
  for (const to of ["/app", "/app/my-work", "/app/tickets", "/app/tickets/new", `/app/tickets/${ticket!.id}`, "/app/board", `/app/board?task=${task!.id}`, "/app/work/list", "/app/work/timeline", "/app/projects",
    "/app/projects/new", `/app/projects/${project!.id}`, "/app/workload", "/app/portfolio", "/app/files", "/app/approvals", "/app/settings/members", "/app/settings/plan", "/app/settings/ai-usage",
    "/app/settings/audit", "/app/kb", "/app/time", "/app/reports", "/app/automations", "/app/autopilot", "/app/email", "/app/settings/portal", "/app/settings/webhooks", "/app/settings/import"]) {
    await page.goto(to); await settled(page);
    expect(problems.map((p) => `${to}: ${p}`)).toEqual([]);
    await expect(page.getByText("We couldn't load this."), to).toHaveCount(0);
  }
  await page.goto(`/app/tickets/${ticket!.id}`); await settled(page); await shot(page, "ticket-bare");
  await open(page, requester); await settled(page); await shot(page, "requester-bare");
  await page.goto("/app/tickets/new"); await settled(page);
  expect(problems).toEqual([]);
});
