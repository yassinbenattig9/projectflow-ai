import { expect, test, type Page } from "@playwright/test";

// Shared components on /gallery.html: keyboard, focus and layout. Needs no database, but the dev server (`pnpm dev`): the page isn't built.
test.use({ baseURL: process.env.E2E_GALLERY_URL ?? "http://localhost:5173" });
const last = (page: Page) => page.getByTestId("last");
test.beforeEach(({ page }) => page.goto("/gallery.html"));

test("dialog traps focus, closes on Escape and gives focus back", async ({ page }) => {
  const opener = page.getByRole("region", { name: "Overlays" }).getByRole("button", { name: "Title" });
  await opener.click();
  const dialog = page.getByRole("dialog", { name: "New request" });
  await expect(dialog.getByLabel("Title")).toBeFocused();
  for (let i = 0; i < 8; i++) { await page.keyboard.press("Tab"); expect(await page.evaluate(() => document.activeElement === document.body || !!document.activeElement?.closest("dialog"))).toBe(true); }
  // Escape in a menu closes the menu only
  await dialog.getByRole("button", { name: /^Assignee/ }).click();
  await expect(page.getByRole("combobox", { name: "Assignee" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("combobox", { name: "Assignee" })).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();
});

test("a destructive confirm starts on Cancel and answers once", async ({ page }) => {
  await page.getByRole("button", { name: "Delete comment" }).click();
  await expect(page.getByRole("alertdialog").getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(last(page)).toHaveText("false");
  await page.getByRole("button", { name: "Delete comment" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete comment" }).click();
  await expect(last(page)).toHaveText("true");
});

test("menu: roving focus, disabled rows skipped, type to find", async ({ page }) => {
  const button = page.getByRole("region", { name: "Segmented, Select, Menu" }).getByRole("button", { name: "Status" });
  await button.focus();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("menuitem", { name: "New" })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("menuitem", { name: "Blocked" })).toBeFocused();
  await page.keyboard.press("d");
  await expect(page.getByRole("menuitem", { name: "Delete" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(last(page)).toHaveText("delete");
  await expect(button).toBeFocused();
});

test("long menu: search ignores accents", async ({ page }) => {
  const button = page.getByRole("region", { name: "Segmented, Select, Menu" }).getByRole("button", { name: /^Assignee/ });
  await button.click();
  await page.keyboard.type("elodie");
  await expect(page.getByRole("listbox", { name: "Assignee" }).getByRole("option")).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect(button).toHaveAccessibleName("Assignee: Élodie Petit");
  await expect(button).toBeFocused();
});

test("shortcuts: off while typing or in a dialog, and can be turned off", async ({ page }) => {
  await page.keyboard.press("c");
  await expect(last(page)).toHaveText("c");
  await page.keyboard.press("g"); await page.keyboard.press("t");
  await expect(last(page)).toHaveText("g t");
  const field = page.getByRole("region", { name: "Fields" }).getByLabel("Title");
  await field.click(); await page.keyboard.type("c");
  await expect(field).toHaveValue("c");
  await expect(last(page)).toHaveText("g t");
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(last(page)).toHaveText("mod+Enter");
  await field.blur();
  await page.keyboard.press("?");
  const help = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(help.getByText("New request")).toBeVisible();
  await page.keyboard.press("c");
  await expect(last(page)).toHaveText("mod+Enter");
  await help.getByRole("switch").uncheck();
  await expect(help.getByText("New request")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.keyboard.press("c");
  await expect(last(page)).toHaveText("mod+Enter");
});

test("tooltip shows on keyboard focus and Escape hides it", async ({ page }) => {
  await page.getByRole("region", { name: "Button" }).getByRole("button", { name: "Try again" }).focus();
  for (let i = 0; i < 2; i++) await page.keyboard.press("Tab"); // the loading button, then (disabled ones skipped) the search icon
  await expect(page.getByRole("tooltip")).toContainText("Search");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("tooltip")).toHaveCount(0);
});

for (const theme of ["light", "dark"]) for (const lang of ["en", "fr"]) for (const [size, width] of [["d", 1440], ["m", 375]] as const) {
  test(`fits ${width}px, ${theme}, ${lang}`, async ({ browser, baseURL }) => {
    const ctx = await browser.newContext({ viewport: { width, height: 900 }, ...(size === "m" ? { hasTouch: true, isMobile: true } : {}) });
    await ctx.addInitScript(([a, b]) => { localStorage.setItem("pf-theme", a!); localStorage.setItem("pf-lang", b!); }, [theme, lang]);
    const page = await ctx.newPage();
    await page.goto(new URL("/gallery.html", baseURL).href);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    if (size === "m") expect(await page.locator(".btn").evaluateAll((all) => all.filter((b) => b.getBoundingClientRect().height < 44).length)).toBe(0);
    if (process.env.SHOTS) {
      await page.screenshot({ path: `${process.env.SHOTS}/${theme}-${lang}-${size}.png`, fullPage: true });
      await page.getByRole("region", { name: "Segmented, Select, Menu" }).getByRole("button", { name: /Moreau/ }).click();
      await page.screenshot({ path: `${process.env.SHOTS}/${theme}-${lang}-${size}-menu.png`, animations: "disabled" });
      await page.keyboard.press("Escape");
      await page.getByRole("region", { name: "Overlays" }).getByRole("button").nth(1).click();
      await page.screenshot({ path: `${process.env.SHOTS}/${theme}-${lang}-${size}-confirm.png`, animations: "disabled" });
    }
    await ctx.close();
  });
}
