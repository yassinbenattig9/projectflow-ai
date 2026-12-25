import { expect, test } from "@playwright/test";
import { addMember, newWorkspace, open, settled, watch } from "./util";
test.describe.configure({ mode: "parallel" });
const TABS = ["profile", "organization", "members", "teams", "audit", "skills", "catalog", "sla", "ai-usage", "plan", "import", "portal", "email", "api-keys", "webhooks"];

const ROLES = ["admin", "manager", "agent", "requester"] as const;
for (const role of ROLES) {
  test(`every settings tab loads cleanly for a ${role}`, async ({ page }) => {
    test.setTimeout(60_000);
    const ws = await newWorkspace();
    const user = role === "admin" ? ws.admin : await addMember(ws, role);
    const problems = watch(page);
    await open(page, user, "/app/settings/profile");
    const nav = page.getByRole("navigation", { name: "Settings sections" });
    await expect(nav).toBeVisible();
    const mine = await nav.getByRole("link").evaluateAll((a) => a.map((x) => x.getAttribute("href")!));
    if (role === "admin") expect(mine.length).toBeGreaterThan(12);
    const report: string[] = [];
    // every tab there is, by address: a role without it must get a plain refusal, not errors
    for (const path of TABS.map((x) => `/app/settings/${x}`)) {
      await page.goto(path);
      await settled(page);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      if (!mine.includes(path)) await expect(page.getByText("You don’t have access to this page")).toBeVisible();
      report.push(...problems.splice(0).map((p) => `${path}: ${p}`));
    }
    expect(report).toEqual([]);
  });
}
