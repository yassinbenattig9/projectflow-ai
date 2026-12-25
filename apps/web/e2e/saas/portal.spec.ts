import { expect, test, type Page } from "@playwright/test";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { API, WEB, newWorkspace, ok, open, runId, service, settled, watch, type Workspace } from "./util";

test.describe.configure({ mode: "parallel" });
// 10 submissions an hour per address: forget this machine's earlier runs
test.beforeAll(async () => { await service.from("portal_hits").delete().like("key", "%:ip:%"); });

/** The secret link of the contact's latest message about `template`, as the mail would carry it. */
async function mailedLink(orgId: string, template: string, email: string) {
  let path = "";
  await expect.poll(async () => {
    const rows = await ok(service.from("mail_outbox").select("data").eq("org_id", orgId).eq("template", template).eq("to_email", email).order("created_at", { ascending: false }).limit(1));
    return (path = (rows?.[0]?.data as { path?: string })?.path ?? "");
  }).not.toBe("");
  return `${WEB}${path}`;
}

async function fill(page: Page, slug: string, email: string, title: string, file?: string) {
  await page.goto(`/p/${slug}`);
  await page.getByLabel("Your email").fill(email);
  await page.getByLabel(/^Your name/).fill("Vera Visitor");
  await page.getByLabel("What is it about?").fill(title);
  await page.getByLabel("Your message").fill("The door badge stopped working this morning.");
  if (file) await page.locator('input[type="file"]').setInputFiles({ name: file, mimeType: "text/plain", buffer: Buffer.from("badge log: reader 3 refused") });
  await page.waitForTimeout(3200); // the form refuses anything filled in under 3 s
  await page.getByRole("button", { name: "Send request" }).click();
  await expect(page.getByRole("heading", { name: "We received your request" })).toBeVisible();
}

async function enable(page: Page, ws: Workspace, slug: string, sites = "") {
  await open(page, ws.admin, "/app/settings/portal");
  await page.getByLabel("Address", { exact: true }).fill(slug);
  await page.getByText("Portal is open to the public").click();
  if (sites) await page.getByLabel("Sites allowed to show it").fill(sites);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("link", { name: /Open the portal/ })).toBeVisible();
}

test("request with a file, staff and visitor talk, reopen, rate, then block", async ({ page, browser }) => {
  test.setTimeout(60_000);
  const ws = await newWorkspace(), slug = `e2e-${runId()}`, email = `vera-${runId()}@example.test`;
  const title = `Badge broken ${runId()}`, note = `secret note ${runId()}`, answer = `public answer ${runId()}`;
  const staffProblems = watch(page);
  await enable(page, ws, slug);

  const outside = await browser.newContext();
  const visitor = await outside.newPage();
  const visitorProblems = watch(visitor);
  await fill(visitor, slug, email, title, "badge.txt");

  const ticket = await ok(service.from("tickets").select("id").eq("org_id", ws.orgId).eq("title", title).single()) as { id: string };
  await page.goto(`/app/tickets/${ticket.id}`);
  const talk = page.getByRole("region", { name: "Conversation" });
  // the request says who asked, and that they are outside the company
  await expect(talk.getByRole("article").first()).toContainText("Vera Visitor");
  await expect(talk.getByRole("article").first()).toContainText("Customer");
  await expect(page.getByText("badge.txt").first()).toBeVisible();
  const way = page.getByRole("radiogroup", { name: "Reply or internal note" });
  await way.getByRole("radio", { name: "Internal note" }).click();
  await page.getByRole("combobox", { name: "Internal note" }).fill(note);
  await page.getByRole("button", { name: "Add note" }).click();
  await expect(talk.getByRole("article").getByText(note)).toBeVisible();
  await way.getByRole("radio", { name: "Reply" }).click();
  await expect(talk.getByText(`This reply is emailed to ${email}, outside your company.`)).toBeVisible();
  await page.getByRole("combobox", { name: "Reply" }).fill(answer);
  await page.getByRole("button", { name: "Send reply" }).click();
  await expect(talk.getByRole("article").getByText(answer)).toBeVisible();

  await visitor.goto(await mailedLink(ws.orgId, "ticket_received", email));
  await expect(visitor.getByRole("heading", { name: title })).toBeVisible();
  await expect(visitor.getByText(answer)).toBeVisible();
  await expect(visitor.getByText(note)).toHaveCount(0);
  await expect(visitor.getByRole("button", { name: /badge\.txt/ })).toBeVisible();
  expect(visitor.url()).not.toContain("#"); // the key leaves the address bar
  const download = visitor.waitForEvent("download");
  await visitor.getByRole("button", { name: /badge\.txt/ }).click();
  expect((await download).suggestedFilename()).toBe("badge.txt");

  const props = page.getByRole("group", { name: "Properties" });
  await page.goto(`/app/tickets/${ticket.id}`);
  // routing may have handed it to the admin already; if not, take it
  await expect(props).toBeVisible();
  if (!(await props.getByRole("button", { name: "Change owner" }).innerText()).includes(ws.admin.name)) {
    await props.getByRole("button", { name: "Change owner" }).click();
    await page.getByRole("menuitem", { name: `${ws.admin.name} (me)` }).click();
    await expect(props.getByRole("button", { name: "Change owner" })).toContainText(ws.admin.name);
  }
  await props.getByRole("button", { name: "Change status" }).click();
  await page.getByRole("menuitem", { name: "Resolved" }).click();
  await expect(props.getByRole("button", { name: "Change status" })).toContainText("Resolved");

  await visitor.reload();
  await visitor.getByLabel(/Still not solved/).fill("It failed again.");
  await visitor.getByRole("button", { name: "Reopen and send" }).click();
  await expect(visitor.getByText("In progress", { exact: true })).toBeVisible();
  await expect(props.getByText("Reopened ×1")).toBeVisible(); // live, without a reload
  await expect(talk.getByText("It failed again.")).toBeVisible();

  await page.getByRole("combobox", { name: "Reply" }).fill("Replaced the reader.");
  await page.getByRole("button", { name: "Send and resolve" }).click();
  await expect(props.getByRole("button", { name: "Change status" })).toContainText("Resolved");
  await visitor.reload();
  await visitor.getByRole("radio", { name: "4 stars" }).check({ force: true });
  await visitor.getByRole("button", { name: "Send rating" }).click();
  await expect(visitor.getByText("Closed", { exact: true })).toBeVisible();
  await expect.poll(async () => (await ok(service.from("tickets").select("rating").eq("id", ticket.id).single()) as { rating: number }).rating).toBe(4);
  await settled(visitor);
  expect(visitorProblems.splice(0)).toEqual([]);

  // block the contact: same answer to the visitor, nothing arrives, the old link is dead
  const contact = await ok(service.from("contacts").select("id").eq("org_id", ws.orgId).eq("email", email).single()) as { id: string };
  await page.goto(`/app/contacts/${contact.id}`);
  await page.getByRole("button", { name: "Block", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Block", exact: true }).click();
  await expect(page.getByRole("button", { name: "Unblock" })).toBeVisible();
  await visitor.goto(`/p/${slug}/requests`);
  await expect(visitor.getByRole("heading", { name: "This link no longer works" })).toBeVisible();
  const again = `Blocked try ${runId()}`;
  await fill(visitor, slug, email, again);
  expect(await ok(service.from("tickets").select("id").eq("org_id", ws.orgId).eq("title", again))).toEqual([]);
  expect(visitorProblems.filter((p) => !/^401 /.test(p))).toEqual([]);
  expect(staffProblems).toEqual([]);
  await outside.close();
});

test("the widget opens the form on an allowed site and nowhere else", async ({ page }) => {
  const ws = await newWorkspace(), slug = `e2e-${runId()}`;
  // two "customer sites" on their own ports; only the first is allowed
  const host = createServer((_q, res) => res.setHeader("Content-Type", "text/html")
    .end(`<!doctype html><html lang="en"><body><h1>Customer site</h1><script src="${WEB}/widget.js" data-portal="${slug}"></script></body></html>`));
  const other = createServer(host.listeners("request")[0] as Parameters<typeof createServer>[1]);
  const [allowed, refusedSite] = await Promise.all([host, other].map((s) => new Promise<string>((done) =>
    s.listen(0, "localhost", () => done(`localhost:${(s.address() as AddressInfo).port}`)))));
  try {
    await enable(page, ws, slug, allowed!);
    // everything here is loopback; the served-by-route document would otherwise be treated as a public page
    await page.context().grantPermissions(["local-network-access"]);
    // what vercel.json does in production: /embed/<slug> is served by the API, with frame-ancestors
    await page.route(`${WEB}/embed/${slug}`, async (route) => route.fulfill({ response: await route.fetch({ url: `${API}/portal/${slug}/embed` }) }));

    await page.goto(`http://${allowed}/`);
    await page.getByRole("button", { name: "Help" }).click();
    await expect(page.frameLocator("iframe[title=Help]").getByRole("heading", { name: "Send us a request" })).toBeVisible();

    await page.goto(`http://${refusedSite}/`);
    const refused = page.waitForEvent("console", (m) => m.text().includes("frame-ancestors"));
    await page.getByRole("button", { name: "Help" }).click();
    await refused;
  } finally {
    host.close();
    other.close();
  }
});
