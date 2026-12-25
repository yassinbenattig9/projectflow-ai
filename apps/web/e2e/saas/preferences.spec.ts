import { expect, test } from "@playwright/test";
import { newWorkspace, ok, open, service, settled, watch } from "./util";

test("notification preferences are saved; the email page says mail is off", async ({ page }) => {
  const ws = await newWorkspace();
  const problems = watch(page);
  await open(page, ws.admin, "/app/settings/profile");
  const area = page.getByRole("region", { name: "Notifications" });
  await expect(area).toBeVisible();
  const way = area.getByRole("combobox").first();
  const saved = page.waitForResponse((r) => r.url().includes("/notification_prefs") && r.request().method() === "POST");
  await way.selectOption("off");
  expect((await saved).ok()).toBe(true);
  await page.reload();
  await expect(area.getByRole("combobox").first()).toHaveValue("off");
  expect(await ok(service.from("notification_prefs").select("in_app, email").eq("user_id", ws.admin.id))).toEqual([{ in_app: false, email: false }]);

  await page.goto("/app/settings/email");
  await expect(page.getByText("Email is not set up on this server").first()).toBeVisible();
  await settled(page);
  expect(problems).toEqual([]);
});
