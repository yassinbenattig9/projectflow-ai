import { expect, test } from "@playwright/test";
import { seat } from "./helpers";

test("the sidebar, its shortcuts and the old addresses", async ({ page }) => {
  await seat(page, "Karim Haddad");
  const nav = page.getByRole("navigation", { name: "Main" }).first();
  await expect(nav.getByRole("link", { name: "Home" })).toHaveAttribute("aria-current", "page");
  for (const [path, place] of [["/app/board", "Tasks"], ["/app/work/calendar", "Tasks"], ["/app/portfolio", "Projects"], ["/app/approvals", "Home"]] as const) {
    await page.goto(path);
    await expect(nav.getByRole("link", { name: place })).toHaveAttribute("aria-current", "page");
  }
  await page.goto("/app/my-work");
  await expect(page).toHaveURL(/\/app$/);
  await expect(page.getByRole("heading", { name: "Needs you", exact: true })).toBeVisible();
  await page.keyboard.press("g"); await page.keyboard.press("p");
  await expect(page).toHaveURL(/\/app\/projects$/);
  await page.keyboard.press("c");
  await expect(page.getByRole("menuitem", { name: "Task" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menuitem", { name: "Task" })).toBeHidden();
  await page.keyboard.press("?");
  await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Fold the sidebar" }).click();
  await page.reload();
  await expect(page.getByRole("button", { name: "Unfold the sidebar" })).toBeVisible();
});

test("a failed count never reads as all clear", async ({ page }) => {
  await seat(page, "Karim Haddad");
  await page.route(/\/rest\/v1\/tickets/, (r) => r.fulfill({ status: 500, body: "{}" }));
  await page.reload();
  await expect(page.getByRole("region", { name: "Needs you" }).getByRole("alert")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/Nothing needs you|things? needs? you\./)).toHaveCount(0);
});

test("search finds a ticket, and Escape gives the focus back", async ({ page }) => {
  await seat(page, "Karim Haddad");
  const open = page.getByRole("banner").getByRole("button", { name: "Search" }).first();
  await open.click();
  await page.getByRole("combobox", { name: "Search" }).fill("vpn");
  await expect(page.getByRole("option", { name: /VPN/ }).first()).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(open).toBeFocused();
  await page.keyboard.press("/");
  await page.getByRole("combobox", { name: "Search" }).fill("vpn");
  await expect(page.getByRole("group", { name: "Tickets" }).getByRole("option").first()).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/app\/tickets\/[0-9a-f-]{36}$/);
});

test("on a phone: tabs, More, and settings as a list then a page", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, locale: "en-US" });
  const page = await ctx.newPage();
  await seat(page, "Alice Martin");
  await expect(page.getByLabel("How can we help?")).toBeVisible();
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("dialog", { name: "More" }).getByRole("link", { name: "Settings" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible();
  await page.getByRole("navigation", { name: "Settings sections" }).getByRole("link", { name: "Profile" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Profile" })).toBeVisible();
  await page.getByRole("main").getByRole("link", { name: "Settings" }).click();
  await expect(page).toHaveURL(/\/app\/settings$/);
  await ctx.close();
});
