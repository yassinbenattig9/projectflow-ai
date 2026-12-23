import { expect, type Page } from "@playwright/test";

/** Sign in through a one-click demo seat (needs a build with VITE_DEMO_PASSWORD) and land on the overview. */
export async function seat(page: Page, name: string) {
  await page.goto("/login");
  await page.getByRole("button", { name: new RegExp(name) }).click();
  await expect(page).toHaveURL(/\/app\/?$/);
}

/** Unique per run, so specs can rerun against the same database. */
export const runId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
