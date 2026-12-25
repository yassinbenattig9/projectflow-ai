import { expect, test, type Locator, type Page } from "@playwright/test";
import { addMember, newWorkspace, ok, open, runId, service, settled, watch, type User, type Workspace } from "./util";

test.describe.configure({ mode: "parallel" });
test.setTimeout(60_000);

type Ticket = { id: string; number: number };
/** `assignee_id` is given after filing: the insert itself routes. */
async function ticket(ws: Workspace, { assignee_id, ...over }: Record<string, unknown> = {}) {
  const tk = await ok(service.from("tickets").insert({ org_id: ws.orgId, title: `Printer ${runId()}`, description: "It stopped.", ...(!("contact_id" in over) && { requester_id: ws.admin.id }), ...over }).select("id, number").single()) as Ticket;
  if (assignee_id) await ok(service.from("tickets").update({ assignee_id }).eq("id", tk.id));
  return tk;
}
async function contact(ws: Workspace, lang: "en" | "fr" = "en") {
  const email = `cleo-${runId()}@example.test`;
  const id = await ok(service.rpc("contact_upsert", { p_org: ws.orgId, p_email: email, p_name: "Cléo Client" })) as string;
  await ok(service.from("contacts").update({ lang }).eq("id", id));
  return { id, email };
}
const row = async (id: string) => await ok(service.from("tickets").select("*").eq("id", id).single()) as Record<string, unknown>;
const props = (page: Page) => page.getByRole("group", { name: "Properties" });
const talk = (page: Page) => page.getByRole("region", { name: "Conversation" });
const composer = (page: Page, name = "Reply") => page.getByRole("combobox", { name, exact: true });
async function as(page: Page, user: User, to: string, problems?: string[]) {
  await open(page, user, to);
  await settled(page);
  return problems ?? watch(page);
}
/** Puts files into a drop or paste event, which a test can't do with the mouse. */
async function give(target: Locator, event: "drop" | "paste", name: string, type: string) {
  await target.evaluate((el, [event, name, type]) => {
    const dt = new DataTransfer();
    dt.items.add(new File([type === "image/png" ? Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpXDwAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0)) : "dropped"], name!, { type }));
    el.dispatchEvent(event === "drop" ? new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }) : new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  }, [event, name, type]);
}

test("a saved view shared by one person is used by another, who can't delete it", async ({ page, browser }) => {
  const ws = await newWorkspace(), agent = await addMember(ws, "agent", "Ben Agent");
  const hot = await ticket(ws, { priority: "critical" }), quiet = await ticket(ws, { priority: "low" });
  const mineProblems = watch(page);
  await open(page, ws.admin, "/app/tickets?view=open&priority=critical");
  await page.getByRole("button", { name: "Save view" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name").fill("Critical ones");
  await dialog.getByLabel("Share with the whole support team").check();
  await dialog.getByRole("button", { name: "Save view" }).click();
  await expect(page.getByRole("button", { name: "Critical ones 1" })).toBeVisible();

  const other = await (await browser.newContext()).newPage();
  const theirs = watch(other);
  await open(other, agent, "/app/tickets");
  await other.getByRole("button", { name: "Critical ones 1" }).click();
  await expect(other).toHaveURL(/priority=critical/);
  await expect(other.getByRole("link", { name: new RegExp(`Printer`) })).toHaveCount(1);
  await expect(other.getByRole("button", { name: "Delete view" })).toHaveCount(0);
  await page.getByRole("button", { name: "Delete view" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete view" }).click();
  await expect(page.getByRole("button", { name: /Critical ones/ })).toHaveCount(0);
  expect((await row(hot.id)).priority).toBe("critical");
  expect((await row(quiet.id)).priority).toBe("low");
  expect([...mineProblems, ...theirs]).toEqual([]);
});

test("a canned reply in French, files by drop and paste, sent to a contact and resolved", async ({ page }) => {
  const ws = await newWorkspace(), who = await contact(ws, "fr");
  const tk = await ticket(ws, { contact_id: who.id, assignee_id: ws.admin.id });
  const problems = watch(page);
  await open(page, ws.admin, "/app/settings/canned-replies");
  await page.getByRole("button", { name: "New canned reply" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name", { exact: true }).fill("Hello there");
  await dialog.getByLabel("Text in English").fill("Hello {requester}, {agent} here about {reference}.");
  await dialog.getByLabel("Text in French").fill("Bonjour {requester}, {agent} pour {reference}.");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Hello there")).toBeVisible();

  await page.goto(`/app/tickets/${tk.id}`);
  await composer(page).pressSequentially("/hel");
  await page.getByRole("option", { name: "Hello there" }).click();
  await expect(composer(page)).toHaveValue(new RegExp(`^Bonjour Cléo Client, Ada Admin pour TCK-0*${tk.number}\\.$`));
  await give(composer(page), "drop", "dropped.txt", "text/plain");
  await give(composer(page), "paste", "pasted.png", "image/png");
  const form = page.getByRole("form", { name: "Reply" });
  await expect(form.getByText("dropped.txt")).toBeVisible();
  await expect(form.getByText("pasted.png")).toBeVisible();
  await page.getByRole("button", { name: "Send and resolve" }).click();
  await expect(props(page).getByRole("button", { name: "Change status" })).toContainText("Resolved");
  await expect(talk(page).getByRole("article").getByText("Bonjour Cléo Client")).toBeVisible();
  // shared with the contact: their portal reads the ticket's shared files
  await expect.poll(async () => (await ok(service.from("attachments").select("filename, shared").eq("entity_id", tk.id).order("filename")))).toEqual([{ filename: "dropped.txt", shared: true }, { filename: "pasted.png", shared: true }]);
  const mail = await ok(service.from("mail_outbox").select("template, lang").eq("org_id", ws.orgId).eq("to_email", who.email));
  expect(mail!.length).toBeGreaterThan(0);
  expect(mail!.every((m) => (m as { lang: string }).lang === "fr")).toBe(true);
  await page.reload();
  await settled(page);
  await expect(page.getByRole("list", { name: "Attached files" }).getByText("dropped.txt")).toBeVisible();
  expect(problems).toEqual([]);
});

test("a mention in an internal note notifies and adds a follower the requester never sees", async ({ page, browser }) => {
  const ws = await newWorkspace(), sam = await addMember(ws, "agent", "Sam Second"), rita = await addMember(ws, "requester", "Rita Requester");
  const tk = await ticket(ws, { requester_id: rita.id, assignee_id: ws.admin.id });
  const problems = await as(page, ws.admin, `/app/tickets/${tk.id}`);
  await page.getByRole("radiogroup", { name: "Reply or internal note" }).getByRole("radio", { name: "Internal note" }).click();
  await composer(page, "Internal note").pressSequentially("@Sa");
  await page.getByRole("option", { name: "Sam Second" }).click();
  await page.evaluate(() => new Promise(requestAnimationFrame)); // the caret is put back after the name on the next frame
  await composer(page, "Internal note").pressSequentially("can you look?");
  await page.getByRole("button", { name: "Add note" }).click();
  await expect(talk(page).getByRole("article").getByText("can you look?")).toBeVisible();
  await expect(page.getByRole("complementary", { name: "Ticket details" }).getByRole("listitem").filter({ hasText: "Sam Second" }).getByRole("button", { name: "Remove Sam Second" })).toBeVisible();

  const second = await (await browser.newContext()).newPage();
  const theirs = watch(second);
  await open(second, sam, "/app");
  await second.getByRole("button", { name: /^Notifications/ }).click();
  await second.getByText(/mentioned you/).first().click();
  await expect(second).toHaveURL(new RegExp(tk.id));
  await expect(second.getByText("can you look?")).toBeVisible();

  const asker = await (await browser.newContext()).newPage();
  const askerProblems = watch(asker);
  await open(asker, rita, `/app/tickets/${tk.id}`);
  await settled(asker);
  await expect(asker.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(asker.getByText("can you look?")).toHaveCount(0);
  await expect(asker.getByRole("heading", { name: "Followers" })).toHaveCount(0);
  await expect(talk(asker).getByRole("article")).toHaveCount(1);
  expect(await ok(rita.db.from("ticket_watchers").select("user_id").eq("ticket_id", tk.id))).toEqual([]);
  expect([...problems, ...theirs, ...askerProblems]).toEqual([]);
});

test("bulk change then undo", async ({ page }) => {
  const ws = await newWorkspace();
  const a = await ticket(ws), b = await ticket(ws);
  const problems = await as(page, ws.admin, "/app/tickets");
  await page.getByRole("checkbox", { name: "Select all loaded tickets" }).check();
  const bar = page.getByRole("region", { name: "Selected tickets" });
  await bar.getByRole("button", { name: "Priority" }).click();
  await page.getByRole("menuitem", { name: "Critical" }).click();
  await expect(page.getByText("2 tickets changed")).toBeVisible();
  expect([(await row(a.id)).priority, (await row(b.id)).priority]).toEqual(["critical", "critical"]);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect.poll(async () => [(await row(a.id)).priority, (await row(b.id)).priority]).toEqual(["normal", "normal"]);
  expect(problems).toEqual([]);
});

test("merge, separate again, then split a message into its own ticket", async ({ page }) => {
  const ws = await newWorkspace();
  const keep = await ticket(ws, { title: `Keep ${runId()}` }), drop = await ticket(ws, { title: `Drop ${runId()}` });
  const problems = await as(page, ws.admin, `/app/tickets/${drop.id}`);
  await page.getByRole("button", { name: "Merge", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("combobox").or(dialog.getByRole("searchbox")).or(dialog.getByRole("textbox")).first().fill("Keep");
  await dialog.getByText(/^Keep /).or(dialog.getByRole("option", { name: /Keep / })).first().click();
  await dialog.getByRole("button", { name: /^Merge/ }).click();
  await expect(page).toHaveURL(new RegExp(keep.id));
  await expect(talk(page).getByText("Merged from")).toBeVisible();
  expect((await row(drop.id)).merged_into).toBe(keep.id);
  await page.goto(`/app/tickets/${drop.id}`);
  await page.getByRole("button", { name: "Separate again" }).click();
  await expect(page.getByText("This ticket is on its own again.")).toBeVisible();
  expect((await row(drop.id)).merged_into).toBeNull();
  await expect(page.getByRole("button", { name: "Separate again" })).toHaveCount(0);

  await composer(page).fill("Also the scanner is dead");
  await page.getByRole("button", { name: "Send reply" }).click();
  await talk(page).getByRole("button", { name: "New ticket from this" }).click();
  await page.getByRole("dialog").getByLabel("Short title").fill("Scanner dead");
  await page.getByRole("dialog").getByRole("button", { name: "Create ticket" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Scanner dead" })).toBeVisible();
  await expect(page.getByRole("complementary", { name: "Ticket details" }).getByText("Related to")).toBeVisible();
  expect(problems).toEqual([]);
});

test("one answer resolves a problem and its incidents", async ({ page }) => {
  const ws = await newWorkspace();
  const problem = await ticket(ws, { title: "Network down", assignee_id: ws.admin.id });
  const incident = await ticket(ws, { title: `Wifi ${runId()}` });
  const problems = await as(page, ws.admin, `/app/tickets/${problem.id}`);
  await page.getByRole("complementary", { name: "Ticket details" }).getByRole("button", { name: "Link", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("This ticket").selectOption({ label: "is the problem behind" });
  await dialog.getByRole("combobox").nth(1).or(dialog.getByRole("searchbox")).or(dialog.getByRole("textbox")).first().fill("Wifi");
  await dialog.getByText(/Wifi /).first().click();
  await dialog.getByRole("button", { name: "Link", exact: true }).click();
  await expect(page.getByText("1 incident, 1 open")).toBeVisible();
  await page.getByRole("button", { name: "Resolve all" }).click();
  await page.getByRole("dialog").getByLabel("Message to each requester").fill("The switch was replaced.");
  await page.getByRole("button", { name: "Send and resolve all" }).click();
  await expect(page.getByText("1 incident resolved")).toBeVisible();
  await expect.poll(async () => [(await row(problem.id)).status, (await row(incident.id)).status]).toEqual(["resolved", "resolved"]);
  expect(problems).toEqual([]);
});

test("a custom status reaches the ticket, the list, the portal and the reports", async ({ page, browser }) => {
  const ws = await newWorkspace(), who = await contact(ws), slug = `e2e-${runId()}`;
  await ok(ws.admin.db.from("portal_settings").insert({ org_id: ws.orgId, enabled: true, slug }).select("slug"));
  const tk = await ticket(ws, { contact_id: who.id, assignee_id: ws.admin.id });
  const problems = watch(page);
  await open(page, ws.admin, "/app/settings/statuses");
  await page.getByRole("listitem").filter({ hasText: "Waiting on requester" }).getByRole("button", { name: "Add a status" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name in English").fill("Waiting for parts");
  await dialog.getByLabel("Name in French").fill("En attente de pièces");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Waiting for parts")).toBeVisible();

  await page.goto(`/app/tickets/${tk.id}`);
  await composer(page).fill("The part is ordered.");
  await page.getByRole("button", { name: "Send reply" }).click();
  await expect(composer(page)).toBeFocused(); // sending gives the focus back, which would close a menu opened meanwhile
  await expect(composer(page)).toHaveValue("");
  await props(page).getByRole("button", { name: "Change status" }).click();
  await page.getByRole("menuitem", { name: "Waiting for parts" }).click();
  await expect(props(page).getByRole("button", { name: "Change status" })).toContainText("Waiting for parts");
  await page.goto("/app/tickets");
  await expect(page.getByRole("row").filter({ hasText: "Printer" })).toContainText("Waiting for parts");

  // the portal keeps to its own plain words: the workspace's internal step names stay inside
  let path = "";
  await expect.poll(async () => {
    const mail = await ok(service.from("mail_outbox").select("data").eq("org_id", ws.orgId).eq("to_email", who.email).order("created_at", { ascending: false }));
    return (path = mail!.map((m) => (m as { data: { path?: string } }).data.path).find(Boolean) ?? "");
  }).not.toBe("");
  const visitor = await (await browser.newContext()).newPage();
  const theirs = watch(visitor);
  await visitor.goto(path);
  await expect(visitor.getByText("Waiting for your answer").or(visitor.getByText("Waiting for you")).first()).toBeVisible();

  // reports count by core state, so the ticket is still there
  await page.goto("/app/reports");
  await settled(page);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  expect([...problems, ...theirs]).toEqual([]);
});

test("the assignee can't move a ticket held for approval", async ({ page }) => {
  const ws = await newWorkspace(), agent = await addMember(ws, "agent", "Ben Agent");
  const rita = await addMember(ws, "requester", "Rita Requester");
  const tk = await ticket(ws, { requester_id: rita.id, assignee_id: agent.id });
  await ok(agent.db.rpc("request_approval", { p_ticket: tk.id, p_approvers: [ws.admin.id] }));
  const problems = await as(page, agent, `/app/tickets/${tk.id}`);
  await expect(props(page).getByText("Waiting for approval")).toBeVisible();
  await composer(page).fill("Done already");
  await expect(page.getByRole("button", { name: "Send and resolve" })).toBeDisabled();
  // asking the requester something stays possible: only starting, resolving and closing wait for the approval
  await props(page).getByRole("button", { name: "Change status" }).click();
  await expect(page.getByRole("menuitem", { name: /Resolved/ })).toBeDisabled();
  const refused = await agent.db.from("tickets").update({ status: "resolved" }).eq("id", tk.id);
  expect(refused.error?.message).toMatch(/approv/i);
  expect((await row(tk.id)).status).toBe("assigned");
  expect(problems).toEqual([]);
});

test("a rating shows in the satisfaction report, and imported messages say so", async ({ page }) => {
  const ws = await newWorkspace(), rita = await addMember(ws, "requester", "Rita Requester");
  const tk = await ticket(ws, { requester_id: rita.id, assignee_id: ws.admin.id });
  await ok(service.from("ticket_comments").insert({ ticket_id: tk.id, author_id: rita.id, body: "From the old tool", imported_by: ws.admin.id }));
  await ok(ws.admin.db.from("tickets").update({ status: "resolved" }).eq("id", tk.id).select("id"));
  await ok(rita.db.from("tickets").update({ status: "closed", rating: 5, rating_comment: "Fast and kind" }).eq("id", tk.id).select("id"));
  const problems = await as(page, ws.admin, `/app/tickets/${tk.id}`);
  await expect(talk(page).getByRole("article").filter({ hasText: "From the old tool" })).toContainText("Imported by Ada Admin");
  await expect(page.getByText("Rita Requester rated this 5 out of 5")).toBeVisible();
  await page.goto("/app/tickets/satisfaction");
  await settled(page);
  await expect(page.getByRole("region", { name: "Ratings" })).toContainText("Fast and kind");
  await expect(page.getByText("5 / 5").first()).toBeVisible();
  expect(problems).toEqual([]);
});
