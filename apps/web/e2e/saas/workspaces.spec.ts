import { expect, test } from "@playwright/test";
import { addMember, newUser, newWorkspace, ok, open, runId, service, settled, watch } from "./util";

test.describe.configure({ mode: "parallel" });

test("sign up, create a workspace, see the trial, invite, accept, seats counted", async ({ page, browser }) => {
  const id = runId(), invitee = `e2e-inv-${id}@example.test`;
  const problems = watch(page);
  await page.goto("/signup");
  await page.getByLabel("Full name").fill("Sign Up");
  await page.getByLabel("Work email").fill(`e2e-${id}@example.test`);
  await page.getByLabel("Password").fill(`e2e-${id}-pw`);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/start$/);
  await page.getByLabel("Workspace name").fill(`Signup ${id}`);
  await page.getByRole("button", { name: "Create workspace" }).click();
  await page.getByLabel("Email addresses").fill(invitee);
  await page.getByRole("button", { name: "Create invite links" }).click();
  const link = await page.getByLabel(`Invite link for ${invitee}`).inputValue();

  await page.goto("/app/settings/plan");
  await expect(page.getByText(/Trial: 1[34] days left/).first()).toBeVisible();
  const seats = page.locator("li", { hasText: "Agents, managers and admins" });
  await expect(seats).toContainText("1");
  const before = (await seats.innerText()).match(/(\d+)(?: of |, no limit)/)?.[1];
  expect(before).toBe("1");

  const other = await browser.newContext();
  const guest = await other.newPage();
  const guestProblems = watch(guest);
  await guest.goto(link);
  await guest.getByLabel("Full name").fill("Invited Person");
  await guest.getByLabel("Password").fill(`e2e-${id}-pw2`);
  await guest.getByRole("button", { name: "Create account and join" }).click();
  await expect(guest).toHaveURL(/\/app\/?$/);
  await settled(guest);
  expect(guestProblems).toEqual([]);
  await other.close();

  await page.reload();
  await expect(seats).toContainText(/Seats\s*2(, no limit| of )/);
  expect(problems).toEqual([]);
});

test("two workspaces: switch and deep link without mixing data", async ({ page }) => {
  const a = await newWorkspace(await newUser("Two Spaces"), `Alpha ${runId()}`);
  const b = await newWorkspace(undefined, `Beta ${runId()}`);
  // one person may create one workspace a day: the second one is joined, not created
  await ok(service.from("memberships").insert({ org_id: b.orgId, user_id: a.admin.id, role: "admin" }));
  const ticket = async (orgId: string, title: string) => (await ok(a.admin.db.from("tickets")
    .insert({ org_id: orgId, requester_id: a.admin.id, title, description: `Only in ${title}` }).select("id").single())) as { id: string };
  const inA = `Alpha printer ${runId()}`, inB = `Beta badge ${runId()}`;
  await ticket(a.orgId, inA);
  const second = await ticket(b.orgId, inB);
  const onlyB = await addMember(b, "agent", `Beta Only ${runId()}`);

  const problems = watch(page);
  await open(page, a.admin, "/app/tickets");
  const switcher = page.getByRole("button", { name: /Switch workspace/ }).first();
  const go = async (name: string) => {
    await switcher.click();
    await page.getByRole("menuitemradio", { name: new RegExp(name) }).click();
    await expect(switcher).toHaveAccessibleName(new RegExp(name));
  };
  if (!(await switcher.getAttribute("aria-label"))!.includes(a.name)) await go(a.name);
  await page.goto("/app/tickets");
  await expect(page.getByRole("link", { name: inA }).first()).toBeVisible();
  await expect(page.getByText(inB)).toHaveCount(0);

  await go(b.name);
  await page.goto("/app/tickets");
  await expect(page.getByRole("link", { name: inB }).first()).toBeVisible();
  await expect(page.getByText(inA)).toHaveCount(0);

  await go(a.name);
  await page.goto(`/app/tickets/${second.id}`); // a link from an email, while Alpha is on screen
  await expect(page.getByRole("heading", { name: inB })).toBeVisible();
  await expect(switcher).toHaveAccessibleName(new RegExp(b.name));
  await page.goto("/app/settings/members");
  await expect(page.getByText(onlyB.name)).toBeVisible();
  await go(a.name);
  await page.goto("/app/settings/members");
  await expect(page.getByRole("list", { name: "Members" })).toBeVisible();
  await expect(page.getByText(onlyB.name)).toHaveCount(0);
  await settled(page);
  expect(problems).toEqual([]);
});
