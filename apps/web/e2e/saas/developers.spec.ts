import { expect, test } from "@playwright/test";
import { API, newWorkspace, ok, open, runId, settled, watch } from "./util";

test("an API key reads and writes through /api/v1 until revoked; webhooks refuse unsafe addresses", async ({ page, request }) => {
  const ws = await newWorkspace();
  const title = `API ticket ${runId()}`;
  await ok(ws.admin.db.from("tickets").insert({ org_id: ws.orgId, requester_id: ws.admin.id, title, description: "Read me over the API" }));

  const problems = watch(page, [/^400 POST .*\/v1\/webhooks$/]);
  await open(page, ws.admin, "/app/settings/api-keys");
  await page.getByRole("button", { name: "Create a key" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name").fill("E2E key");
  await dialog.getByLabel("Tickets: Read").check();
  await dialog.getByRole("button", { name: "Create key" }).click();
  const secret = page.getByRole("dialog");
  await expect(secret).toContainText("Copy it now");
  const key = await secret.locator("input, textarea, code").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value ?? e.textContent).find((v) => v && v.length > 30)!);
  expect(key).toBeTruthy();
  await page.keyboard.press("Escape");

  const call = (path = "/api/v1/tickets") => request.get(`${API}${path}`, { headers: { Authorization: `Bearer ${key}` } });
  const listed = await call();
  expect(listed.status()).toBe(200);
  expect(JSON.stringify(await listed.json())).toContain(title);
  expect((await call("/api/v1/projects")).status()).toBe(403); // not in its scopes
  const write = await request.post(`${API}/api/v1/tickets`, { headers: { Authorization: `Bearer ${key}`, "Idempotency-Key": runId() }, data: { title: "nope", description: "read-only key" } });
  expect(write.status()).toBe(403);

  await page.getByRole("button", { name: "Revoke “E2E key”" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Revoke key" }).click();
  await expect(page.getByText("Revoked", { exact: true })).toBeVisible();
  expect((await call()).status()).toBe(401);

  await page.goto("/app/settings/webhooks");
  await page.getByRole("button", { name: "Add a webhook" }).click();
  const form = page.getByRole("dialog");
  await form.getByLabel("Name").fill("Unsafe");
  for (const [url, why] of [
    ["http://example.com/hook", "The address must start with https://"],
    ["https://127.0.0.1/hook", /private|public|not allowed|internal/i],
    ["https://192.168.1.10/hook", /private|public|not allowed|internal/i],
    ["https://localhost/hook", /private|public|not allowed|internal|resolve|find/i],
  ] as const) {
    await form.getByLabel("Address").fill(url);
    const answer = page.waitForResponse((r) => r.url().endsWith("/v1/webhooks") && r.request().method() === "POST");
    await form.getByRole("button", { name: "Add webhook" }).click();
    expect((await answer).status()).toBe(400);
    await expect(form.getByRole("alert")).toContainText(why);
  }
  await page.keyboard.press("Escape");
  await expect(page.getByText("No webhook yet.")).toBeVisible();
  await settled(page);
  expect(problems).toEqual([]);
});
