import { expect, test } from "@playwright/test";
import { addMember, newWorkspace, ok, open, runId, service, settled, watch } from "./util";

test("a lead lets held mail in, an admin allows a blocked address again", async ({ page, browser }) => {
  test.setTimeout(60_000);
  const ws = await newWorkspace(), lead = await addMember(ws, "manager", "Mia Manager");
  const sender = `flood-${runId()}@example.test`, blocked = `bounce-${runId()}@example.test`;
  const why = "More than 20 emails from this sender in one hour";
  await ok(service.from("mail_inbound").insert([1, 2].map((n) => ({ org_id: ws.orgId, provider_id: `e2e-${runId()}-${n}`, from_email: sender, status: "held", last_error: why }))));
  await ok(service.from("mail_suppressions").insert({ email: blocked, reason: "complaint", org_id: ws.orgId }));

  const problems = watch(page);
  await open(page, lead, "/app/settings/email");
  await expect(page.getByRole("heading", { name: "Waiting: too many at once" })).toBeVisible();
  const held = page.getByRole("listitem").filter({ hasText: sender });
  await expect(held).toContainText("2 emails");
  await expect(held).toContainText(why);
  // a manager sees the blocked address but only an admin may allow it
  await expect(page.getByRole("listitem").filter({ hasText: blocked })).toContainText("reported as spam");
  await expect(page.getByRole("button", { name: `Allow ${blocked} again` })).toHaveCount(0);
  await expect(page.getByText("Only an admin can allow an address again.")).toBeVisible();
  await page.getByRole("button", { name: `Let in the mail from ${sender}` }).click();
  await expect(page.getByText("It will be read within a minute or so")).toBeVisible();
  await expect(held).toHaveCount(0);
  expect(await ok(service.from("mail_inbound").select("id").eq("org_id", ws.orgId).eq("status", "held"))).toEqual([]);
  expect(problems).toEqual([]);

  const admin = await (await browser.newContext()).newPage();
  const theirs = watch(admin);
  await open(admin, ws.admin, "/app/settings/email");
  await settled(admin);
  await admin.getByRole("button", { name: `Allow ${blocked} again` }).click();
  await expect(admin.getByText("No blocked address.")).toBeVisible();
  expect(await ok(service.from("mail_suppressions").select("id").eq("email", blocked))).toEqual([]);
  expect(theirs).toEqual([]);
});
