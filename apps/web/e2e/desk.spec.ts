import { expect, test } from "@playwright/test";
import { runId, seat } from "./helpers";

const title = `E2E printer jam ${runId()}`;

test.describe.serial("service desk", () => {
  test("alice creates a ticket", async ({ page }) => {
    await seat(page, "Alice Martin");
    await page.goto("/app/tickets/new");
    await page.getByLabel("What's happening?").fill("E2E test: the printer on floor 2 jams on every page since this morning.");
    await page.getByLabel("Short title").fill(title);
    await page.getByRole("button", { name: "Send request" }).click();
    await expect(page).toHaveURL(/\/app\/tickets\/[0-9a-f-]{36}$/);
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
  });

  test("karim opens it and replies", async ({ page }) => {
    await seat(page, "Karim Haddad");
    await page.goto("/app/tickets");
    await page.getByPlaceholder("Search title or TCK-…").fill(title);
    await page.getByRole("link", { name: title }).first().click();
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
    const reply = `E2E reply ${runId()}`;
    await page.getByLabel("Reply").fill(reply);
    await page.getByRole("button", { name: "Send reply" }).click();
    await expect(page.getByRole("region", { name: "Conversation" }).getByText(reply)).toBeVisible();
  });
});

test("leila moves a task on the board", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 2400 });
  await seat(page, "Leila Mansouri");
  await page.goto("/app/board");
  const task = `E2E task ${runId()}`;
  await page.getByRole("button", { name: "Add task to To do" }).click();
  await page.getByLabel("New task title").fill(task);
  await page.getByLabel("New task title").press("Enter");
  const card = page.getByRole("region", { name: "To do" }).getByRole("button", { name: new RegExp(task) });
  await expect(card).toBeVisible();
  const target = page.getByRole("region", { name: "In progress" });
  // pointer drag: press, a few pixels to activate dnd-kit, then onto the column's first slot (collision is by
  // closest corners, so aim at a card-sized target; tall viewport: no auto-scroll mid-drag). Retried because a
  // live refetch landing mid-drag (realtime after our insert) resets the optimistic move.
  await expect(async () => {
    const from = (await card.boundingBox())!, to = (await target.locator("li").first().boundingBox())!;
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + from.width / 2 + 10, from.y + from.height / 2, { steps: 3 });
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 15 });
    await page.mouse.up();
    await expect(target.getByRole("button", { name: new RegExp(task) })).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 15000 });
  // persisted, not just the optimistic cache
  await page.reload();
  const moved = page.getByRole("region", { name: "In progress" }).getByRole("button", { name: new RegExp(task) });
  await expect(moved).toBeVisible();
  // clean up so reruns don't fill the shared board
  await moved.click();
  page.once("dialog", (d) => void d.accept());
  await page.getByRole("button", { name: "Delete task" }).click();
  await expect(page.getByText("Task deleted")).toBeVisible();
});
