import { expect, test } from "@playwright/test";
import { resolve } from "node:path";
import { newWorkspace, ok, open, service, settled, watch } from "./util";

test.describe.configure({ mode: "parallel" });

const CASES = [
  { file: "excel-fr.csv", source: "CSV file", table: "tickets" },
  { file: "trello.json", source: "Trello", table: "tasks" },
  { file: "jira.csv", source: "Jira", table: "tickets" },
] as const;

for (const c of CASES) {
  test(`import ${c.file}, import it again without duplicates, then undo`, async ({ page }) => {
    test.setTimeout(60_000);
    const ws = await newWorkspace();
    const rows = async () => ((await ok(service.from(c.table).select("id").eq("org_id", ws.orgId))) as unknown[]).length;
    const before = await rows();
    const problems = watch(page);
    await open(page, ws.admin, "/app/settings/import");

    const run = async () => {
      await page.getByRole("radio", { name: c.source }).check();
      await page.locator("#imp-file").setInputFiles(resolve(process.cwd(), "src/features/importer/fixtures", c.file));
      const columns = page.getByRole("heading", { name: "Match the columns" });
      const values = page.getByRole("heading", { name: "Match values and people" });
      await expect(columns.or(values)).toBeVisible();
      if (await columns.isVisible()) await page.getByRole("button", { name: "Continue" }).click();
      await expect(values).toBeVisible();
      const dayFirst = page.getByRole("radio", { name: /Day first/ });
      if (await dayFirst.isVisible()) await dayFirst.check();
      await page.getByRole("button", { name: "Preview" }).click();
      await page.getByRole("button", { name: /^Import \d+ items$/ }).click();
      const summary = page.getByRole("status").filter({ hasText: /imported, \d+ updated, \d+ skipped/ });
      await expect(summary).toBeVisible();
      const [imported, updated, skipped] = (await summary.innerText()).match(/\d+/g)!.map(Number);
      return { imported: imported!, updated: updated!, skipped: skipped! };
    };

    const first = await run();
    expect(first.imported).toBeGreaterThan(0);
    const after = await rows();
    expect(after).toBeGreaterThan(before);

    await page.getByRole("button", { name: "Close" }).click();
    const second = await run();
    expect(second.imported).toBe(0);
    expect(await rows()).toBe(after);

    // undo the import that created the items
    await page.getByRole("button", { name: "Close" }).click();
    await page.getByRole("button", { name: "Report" }).last().click();
    await page.getByRole("button", { name: "Undo this import" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Delete imported items" }).click();
    await expect(page.getByText("Import undone")).toBeVisible();
    await expect.poll(rows).toBe(before);
    await settled(page);
    expect(problems).toEqual([]);
  });
}
