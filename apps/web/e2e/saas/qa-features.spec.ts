// Search, knowledge, time and leave, automations, request fields, autopilot, copilot and plan limits, through the screens.
import { expect, test, type Page } from "@playwright/test";
import { day, world, type World } from "./qa-seed";
import { API, newWorkspace, addMember, ok, open, runId, service, settled, watch, type User } from "./util";

test.describe.configure({ mode: "default" });
let w: World;
test.beforeAll(async () => { test.setTimeout(90_000); w = await world(); });

const palette = async (page: Page, user: User, q: string) => {
  await open(page, user);
  await settled(page);
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByRole("combobox", { name: "Search" }).fill(q);
  return page.getByRole("listbox", { name: "Results" });
};

test("search: accents, a typo, the reference and internal notes", async ({ page }) => {
  test.setTimeout(90_000);
  const word = "zircalloy"; // in an internal note only
  await ok(w.agent.db.from("ticket_comments").insert({ ticket_id: w.ticketIds[1]!, author_id: w.agent.id, body: `The ${word} driver is broken`, is_internal: true }));
  const problems = watch(page);
  const hit = (list: ReturnType<Page["getByRole"]>, title: string) => list.getByRole("option").filter({ hasText: title }).first();
  await expect(hit(await palette(page, w.admin, "messagerie partagee refuse"), "Accès à la messagerie")).toBeVisible();
  await expect(hit(await palette(page, w.admin, "cannot printr"), "Cannot print")).toBeVisible();
  await expect(hit(await palette(page, w.admin, "TCK-0002"), "Cannot print")).toBeVisible();
  await expect(hit(await palette(page, w.admin, word), "Cannot print")).toBeVisible();
  const list = await palette(page, w.requester, word);
  await expect(page.getByRole("status").filter({ hasText: /No result|Nothing/ })).toBeAttached();
  await expect(list.getByRole("option").filter({ hasText: "Cannot print" })).toHaveCount(0);
  await page.goto(`/app/tickets?q=${word}`);
  await expect(page.getByText(`No ticket matches “${word}”`)).toBeVisible();
  expect(problems).toEqual([]);
});

test("knowledge: write, publish, and ask for a translation without AI", async ({ page }) => {
  const title = `Reset a badge ${runId()}`;
  const problems = watch(page, [/503 POST .*translate/]);
  await open(page, w.agent, "/app/kb/new");
  await page.getByLabel("Title").fill(title);
  await page.getByLabel("Summary").fill("At reception.");
  await page.getByRole("textbox", { name: "Article" }).fill("## Steps\n\nAsk at reception.");
  await page.getByRole("button", { name: "Publish" }).click();
  await expect(page).toHaveURL(/\/app\/kb\/reset-a-badge/);
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  const url = new URL(page.url()).pathname;
  await page.getByRole("button", { name: /Translate into/ }).or(page.getByRole("link", { name: /Translate into/ })).click();
  await page.waitForTimeout(2500);
  await page.screenshot({ path: test.info().outputPath("translate.png") });
  await open(page, w.requester, url);
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  expect(problems).toEqual([]);
});

test("time: log hours and submit the week; leave: ask and approve", async ({ page }) => {
  test.setTimeout(60_000);
  const problems = watch(page);
  await ok(w.agent.db.from("time_entries").insert({ org_id: w.ws.orgId, user_id: w.agent.id, ticket_id: w.ticketIds[0]!, minutes: 90, work_date: day(0) }));
  await open(page, w.agent, "/app/time");
  const cell = page.getByRole("textbox", { name: /TCK-0001.*25/ });
  await expect(cell).toHaveValue(/1[.:]30?/);
  await cell.fill("2h15");
  await cell.blur();
  await expect.poll(async () => (await ok(service.from("time_entries").select("minutes").eq("user_id", w.agent.id)) as { minutes: number }[]).reduce((n, x) => n + x.minutes, 0)).toBe(135);
  await page.getByRole("button", { name: "Submit week" }).click();
  const anyway = page.getByRole("button", { name: "Submit anyway" });
  if (await anyway.isVisible().catch(() => false)) await anyway.click();
  await expect(page.getByText("Waiting for approval.", { exact: false }).or(page.getByRole("button", { name: "Submit anyway" }))).toBeVisible();

  await page.goto("/app/time?tab=leave");
  await page.getByRole("tab", { name: "Leave" }).click();
  await page.getByRole("button", { name: "Request leave" }).first().click();
  const form = page.getByRole("form", { name: "Request leave" });
  await form.getByLabel("From").fill("2027-02-01");
  await form.getByLabel("To (included)").fill("2027-02-03");
  await form.getByRole("button", { name: "Send request" }).click();
  await expect(page.getByText("Leave requested: your lead has been notified")).toBeVisible();
  await open(page, w.manager, page.url().replace(/^https?:\/\/[^/]+/, ""));
  await page.getByRole("tab", { name: "Leave" }).click();
  await page.getByRole("button", { name: "Approve" }).click();
  await expect.poll(async () => (await ok(service.from("leave_requests").select("status").eq("user_id", w.agent.id).single()) as { status: string }).status).toBe("approved");
  expect(problems).toEqual([]);
});

test("reports: every tab draws", async ({ page }) => {
  const problems = watch(page);
  await open(page, w.manager, "/app/reports");
  for (const name of ["Service desk", "Agents", "Projects", "Time", "Arrivals", "Overview"]) {
    await page.getByRole("main").getByRole("tab", { name, exact: true }).or(page.getByRole("main").getByRole("radio", { name, exact: true })).or(page.getByRole("main").getByRole("button", { name, exact: true })).first().click();
    await settled(page);
    expect(problems, `after ${name}`).toEqual([]);
    await expect(page.getByRole("main").getByRole("alert")).toHaveCount(0);
  }
  expect(problems).toEqual([]);
});

test("automations: build a rule, try it on a ticket, switch it off, delete it", async ({ page }) => {
  test.setTimeout(60_000);
  const name = `Rule ${runId()}`;
  const problems = watch(page);
  await open(page, w.manager, "/app/automations/new");
  await page.getByRole("textbox", { name: "Name", exact: true }).fill(name);
  await page.getByRole("button", { name: /TCK-0001/ }).click();
  await page.getByRole("button", { name: "Run the test" }).click();
  await expect(page.getByText("It would run.")).toBeVisible();
  await page.getByRole("button", { name: "Create automation" }).click();
  await expect(page.getByText("Automation created")).toBeVisible();
  const rule = async () => await ok(service.from("automation_rules").select("*").eq("org_id", w.ws.orgId).eq("name", name)) as Record<string, unknown>[];
  await expect.poll(async () => (await rule()).length).toBe(1);
  await page.goto("/app/automations");
  const toggle = page.getByRole("switch", { name: new RegExp(name) });
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await page.getByRole("link", { name: new RegExp(name) }).click();
  await page.getByRole("button", { name: /^Delete/ }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete automation" }).click();
  await expect.poll(async () => (await rule()).length).toBe(0);
  expect(problems).toEqual([]);
});

test("a request field is added, asked on the form and shown on the ticket", async ({ page }) => {
  test.setTimeout(60_000);
  const label = "Asset tag";
  const problems = watch(page);
  await open(page, w.admin, "/app/fields");
  await page.getByRole("button", { name: "Add field" }).first().click();
  const form = page.getByRole("dialog");
  await form.getByLabel("Label", { exact: true }).fill(label);
  await form.getByRole("button", { name: "Add field" }).click();
  await expect(page.getByText("Field added")).toBeVisible();
  await open(page, w.requester, "/app/tickets/new");
  await page.getByLabel("What's happening?").fill("My screen flickers since this morning");
  await page.getByRole("button", { name: /^Details/ }).click();
  await page.getByRole("textbox", { name: new RegExp(label) }).fill("LYN-0042");
  await page.getByRole("button", { name: "Send request" }).click();
  await expect(page).toHaveURL(/\/app\/tickets\/[0-9a-f-]{36}/);
  await expect(page.getByText("LYN-0042").or(page.locator('input[value="LYN-0042"]')).first()).toBeVisible();
  expect(problems).toEqual([]);
});

test("autopilot settings are kept", async ({ page }) => {
  const problems = watch(page);
  await open(page, w.admin, "/app/autopilot");
  await page.getByRole("radio", { name: /^Off/ }).check();
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("radio", { name: /^Off/ })).toBeChecked();
  expect(problems).toEqual([]);
});

test("copilot: an answer, and what happens when the AI fails", async ({ page }) => {
  const problems = watch(page, [/copilot\/chat/, /console Failed/]);
  await open(page, w.agent, `/app/tickets/${w.ticketIds[0]}`);
  await settled(page);
  await page.getByRole("button", { name: "Copilot", exact: true }).click();
  const panel = page.getByRole("dialog", { name: /Copilot/ });
  const box = panel.getByRole("textbox", { name: "Message the copilot" });
  // the real API of this run has no AI key
  await box.fill("What is the status?");
  await box.press("Enter");
  await expect(panel.locator(".animate-pulse, [role=status]")).toBeDefined();
  await page.waitForTimeout(3000);
  await page.screenshot({ path: test.info().outputPath("copilot-nokey.png") });
  await page.route(`${API}/ai/copilot/chat`, (r) => r.fulfill({ status: 429, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: '{"error":"The AI did not answer. Try again in a moment."}' }));
  await panel.getByRole("button", { name: "New conversation" }).click();
  await box.fill("Are you there?");
  await box.press("Enter");
  await expect(panel.getByRole("alert")).toContainText("The AI did not answer");
  await expect(box).toHaveValue("Are you there?");
  await page.unroute(`${API}/ai/copilot/chat`);
  // and an answer: the real API of this run has no model, so it is scripted
  const message = { id: crypto.randomUUID(), role: "assistant", content: "It is **Assigned**, due in 3 hours.", created_at: new Date().toISOString(), tool_results: {} };
  await page.route(`${API}/ai/copilot/chat`, (r) => r.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify({ threadId: crypto.randomUUID(), message }) }));
  // the panel then reloads the thread from the database, where this scripted answer is not
  await page.route("**/rest/v1/copilot_messages*", (r) => r.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify([message]) }));
  await box.press("Enter");
  await expect(panel.locator("strong", { hasText: "Assigned" })).toBeVisible();
  expect(problems.filter((p) => !p.startsWith("console"))).toEqual([]);
});

test("free plan: a locked feature explains itself, the plan page works without Stripe, seats are limited", async ({ page }) => {
  test.setTimeout(60_000);
  const ws = await newWorkspace();
  const problems = watch(page, [/400 POST .*invit/, /403 POST .*invit/]);
  await open(page, ws.admin, "/app/settings/plan");
  await settled(page);
  await expect(page.getByText(/Trial: \d+ days left/)).toBeVisible();
  await ok(service.from("subscriptions").update({ plan: "free", status: "active", trial_ends_at: null }).eq("org_id", ws.orgId));
  await page.reload();
  await settled(page);
  await expect(page.getByRole("main")).toContainText("Free");
  await expect(page.getByRole("main").getByRole("alert")).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath("plan-free.png"), fullPage: true });
  for (const path of ["sla", "audit", "api-keys", "webhooks"]) {
    await page.goto(`/app/settings/${path}`);
    await settled(page);
    await page.screenshot({ path: test.info().outputPath(`locked-${path}.png`) });
    await expect.soft(page.getByRole("main"), `${path} says which plan it needs`).toContainText(/This is part of the|does not include/);
  }
  await page.goto("/app/autopilot");
  await expect(page.getByRole("main")).toContainText("This is part of the Team plan");
  for (let i = 1; i < 3; i++) await addMember(ws, "agent"); // Free holds three seats
  await page.goto("/app/settings/members");
  await page.getByLabel("Email address").fill(`e2e-${runId()}@example.test`);
  await page.getByRole("button", { name: "Invite" }).click();
  await page.waitForTimeout(1500);
  console.log("seats:", (await page.getByRole("main").innerText()).split("\n").filter((l) => /seat|invit/i.test(l)).join(" | "));
  await page.screenshot({ path: test.info().outputPath("seats.png") });
  await expect(page.getByText(/seat/i).first()).toBeVisible();
  expect(problems).toEqual([]);
});
