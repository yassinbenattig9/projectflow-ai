import { expect, test } from "@playwright/test";
import { runId } from "./helpers";

test("signup, create a workspace, reach Home", async ({ page }) => {
  const id = runId();
  await page.goto("/signup");
  await page.getByLabel("Full name").fill("E2E Tester");
  await page.getByLabel("Work email").fill(`e2e-${id}@example.test`);
  await page.getByLabel("Password").fill(`e2e-${id}-pw`); // throwaway local account
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/start$/);
  await page.getByLabel("Workspace name").fill(`E2E Workspace ${id}`);
  await page.getByRole("button", { name: "Create workspace" }).click();
  await expect(page.getByRole("heading", { name: "Invite your teammates" })).toBeVisible();
  await page.getByRole("button", { name: "Skip for now" }).click();
  await page.getByRole("link", { name: "Go to Home" }).click();
  await expect(page).toHaveURL(/\/app\/?$/);
  // the checklist ticks itself, and closing it is for good
  const setup = page.getByRole("region", { name: "Your first 10 minutes" });
  await expect(setup.getByText("0 of 5 done")).toBeVisible();
  const saved = page.waitForResponse((r) => r.url().includes("/auth/v1/user") && r.request().method() === "PUT");
  await page.getByRole("button", { name: "Hide the setup checklist" }).click();
  expect((await saved).ok()).toBe(true);
  await expect(setup).toBeHidden();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Needs you", exact: true })).toBeVisible();
  await expect(setup).toBeHidden();
});

test("the FR switch shows French on the login page", async ({ page }) => {
  await page.goto("/login");
  await expect(page.getByRole("heading", { name: "Welcome back." })).toBeVisible();
  await page.getByRole("group", { name: "Language" }).getByRole("button", { name: "Français" }).click();
  await expect(page.locator("html")).toHaveAttribute("lang", "fr");
  await expect(page.getByRole("button", { name: "Se connecter" })).toBeVisible();
});
