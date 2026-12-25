// Two-step verification needs Auth with TOTP switched on, as supabase/config.jsonc asks; a stack started before that setting skips those
// two tests (`supabase stop && supabase start` applies it).
import { createHmac } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { addMember, newWorkspace, ok, open, runId, service, settled, watch, type User } from "./util";

// one after the other: Auth allows 30 sign-ins per 5 minutes
test.describe.configure({ mode: "default" });
test.setTimeout(90_000);

/** RFC 6238: HMAC-SHA1 of the 30 second counter, six digits. */
function totp(secret: string, at = Date.now()) {
  const bits = [...secret.replace(/[\s=]/g, "")].map((c) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c).toString(2).padStart(5, "0")).join("");
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const h = createHmac("sha1", key).update(counter).digest(), o = h[h.length - 1]! & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}
/** A code the server can't accept now. */
const wrong = (secret: string) => { const good = [-1, 0, 1].map((d) => totp(secret, Date.now() + d * 30_000)); return ["000000", "111111", "222222", "333333"].find((c) => !good.includes(c))!; };

async function signIn(page: Page, user: User, password = user.password) {
  await page.goto("/favicon.svg");
  await page.evaluate(() => localStorage.clear());
  await page.goto("/login");
  await page.getByLabel("Work email").fill(user.email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}
/** Goes through the set-up form on screen; returns the key and the recovery codes. */
async function enrol(page: Page) {
  const key = page.locator("code").first(), off = page.getByText(/enroll is disabled/i);
  await expect(key.or(off)).toBeVisible();
  test.skip(await off.isVisible(), "this stack's Auth has TOTP switched off: restart Supabase to apply config.jsonc");
  await expect(page.getByRole("img", { name: "QR code for your authenticator app" })).toBeVisible();
  const secret = (await key.innerText()).replace(/\s/g, "");
  await page.getByLabel("2. Enter the code it shows").fill(totp(secret));
  await page.getByRole("button", { name: "Turn on two-step verification" }).click();
  const codes = await recoveryCodes(page);
  return { secret, codes };
}
async function recoveryCodes(page: Page) {
  await expect(page.getByRole("heading", { name: "Save your recovery codes" })).toBeVisible();
  const codes = await page.getByRole("listitem").filter({ hasText: /^\w{4}-\w{4}-\w{4}-\w{4}$/ }).allInnerTexts();
  expect(codes).toHaveLength(10);
  await page.getByLabel("I saved these codes").check();
  await page.getByRole("button", { name: "Finish" }).click();
  return codes;
}
async function code(page: Page, value: string) {
  await page.getByLabel("6-digit code").fill(value);
  await page.getByRole("button", { name: "Verify and continue" }).click();
}
const signedIn = (page: Page) => expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();

test("two-step verification: on, sign in, wrong code, new codes, off, recovery code", async ({ page }) => {
  const ws = await newWorkspace(), user = ws.admin;
  // a wrong code answers 422 from Auth: that is the point
  const problems = watch(page, [/422 POST .*\/verify/, /400 POST .*\/verify/]);
  await open(page, user, "/app/settings/security");
  await page.getByRole("button", { name: "Set up two-step verification" }).click();
  let { secret, codes } = await enrol(page);
  await expect(page.getByText("It is on.")).toBeVisible();

  await signIn(page, user);
  await expect(page.getByRole("heading", { name: "Enter your verification code" })).toBeVisible();
  await code(page, wrong(secret));
  await expect(page.getByRole("alert")).toContainText("That code isn't right");
  await code(page, totp(secret));
  await signedIn(page);

  await page.goto("/app/settings/security");
  await page.getByRole("button", { name: "Create new recovery codes" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Create new codes" }).click();
  const renewed = await recoveryCodes(page);
  expect(renewed).not.toEqual(codes);

  await page.getByRole("button", { name: "Turn it off" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Turn it off" }).click();
  const confirm = page.getByRole("dialog", { name: "Confirm it's you" });
  await confirm.getByLabel("6-digit code").fill(totp(secret));
  await confirm.getByRole("button", { name: "Confirm" }).click();
  await expect(page.getByRole("button", { name: "Set up two-step verification" })).toBeVisible();

  await page.getByRole("button", { name: "Set up two-step verification" }).click();
  ({ secret, codes } = await enrol(page));
  await signIn(page, user);
  await page.getByRole("button", { name: "I don't have my phone" }).click();
  await page.getByLabel("Recovery code").fill("aaaa-aaaa-aaaa-aaaa");
  await page.getByRole("button", { name: "Use this recovery code" }).click();
  await expect(page.getByRole("alert")).toContainText("That recovery code isn't right");
  await page.getByLabel("Recovery code").fill(codes[0]!);
  await page.getByRole("button", { name: "Use this recovery code" }).click();
  await signedIn(page);
  await page.goto("/app/settings/security");
  await expect(page.getByRole("button", { name: "Set up two-step verification" })).toBeVisible();
  expect(problems).toEqual([]);
});

test("an admin requires two steps and a member without it is taken through the set-up", async ({ page, browser }) => {
  const ws = await newWorkspace(), member = await addMember(ws, "agent", "Ben Agent");
  const problems = watch(page);
  await open(page, ws.admin, "/app/settings/security");
  await page.getByRole("button", { name: "Set up two-step verification" }).click();
  await enrol(page);
  await page.goto("/app/settings/access");
  await page.getByLabel("People have").selectOption("0");
  await page.getByRole("button", { name: "Require it" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Require it" }).click();
  await expect(page.getByText(/^Required since/)).toBeVisible();
  expect(problems).toEqual([]);

  const theirs = await (await browser.newContext()).newPage();
  await signIn(theirs, member);
  await expect(theirs.getByRole("heading", { name: "Set up two-step verification" })).toBeVisible();
  await expect(theirs.getByText(`${ws.name} asks for a second step`)).toBeVisible();
  expect((await member.db.from("tickets").select("id").eq("org_id", ws.orgId)).data).toEqual([]);
  await enrol(theirs);
  await signedIn(theirs);
});

test("signing out another device closes it", async ({ page, browser }) => {
  const ws = await newWorkspace();
  const other = await (await browser.newContext()).newPage();
  await open(other, ws.admin, "/app");
  await signedIn(other);
  await signIn(page, ws.admin);
  await signedIn(page);
  const problems = watch(page);
  await page.goto("/app/settings/security");
  await page.getByRole("button", { name: "Sign out all others" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByText("This device")).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign out all others" })).toHaveCount(0);
  await other.reload();
  await expect(other).toHaveURL(/\/login/);
  expect(problems).toEqual([]);
});

test("change the password, then the email address", async ({ page }) => {
  const ws = await newWorkspace(), user = ws.admin, password = `pw-${runId()}-${runId()}`, email = `e2e-${runId()}@example.test`;
  await signIn(page, user);
  await signedIn(page);
  const problems = watch(page, [/400 PUT .*\/user/, /422 PUT .*\/user/]);
  await page.goto("/app/settings/profile");
  await page.getByLabel("Current password").fill("not-the-password");
  await page.getByLabel("New password", { exact: true }).fill(password);
  await page.getByLabel("Repeat new password").fill(password);
  await page.getByRole("button", { name: "Change password" }).click();
  // a stack without "require the current password" accepts it anyway; config.jsonc asks for it
  const refused = page.getByText("Your current password isn't right."), done = page.getByText("Password changed. Your other devices were signed out.");
  await expect(refused.or(done)).toBeVisible();
  if (await refused.isVisible()) {
    await page.getByLabel("Current password").fill(user.password);
    await page.getByRole("button", { name: "Change password" }).click();
    await expect(done).toBeVisible();
  }
  await signIn(page, user, password);
  await signedIn(page);

  await page.goto("/app/settings/profile");
  await page.getByLabel("New email address").fill(email);
  await page.getByRole("button", { name: "Change email" }).click();
  await expect(page.getByText("Check both mailboxes to finish")).toBeVisible();
  expect(problems).toEqual([]);
});

test("a verified company address joins by itself", async ({ page }) => {
  const ws = await newWorkspace(), domain = `d${runId()}.test`, email = `jo@${domain}`, password = `pw-${runId()}-${runId()}`;
  await ok(ws.admin.db.from("workspace_domains").insert({ org_id: ws.orgId, domain }).select("id"));
  await ok(service.from("workspace_domains").update({ verified_at: new Date().toISOString() }).eq("domain", domain));
  const problems = watch(page);
  await open(page, ws.admin, "/app/settings/access");
  await page.getByText(`People at ${domain} can join by themselves`).click();
  await expect(page.getByRole("switch", { name: `People at ${domain} can join by themselves` }).or(page.getByRole("checkbox", { name: `People at ${domain} can join by themselves` }))).toBeChecked();
  expect(problems).toEqual([]);

  // only an address proven by a mailbox check counts: take the confirmation link a sign-up would email
  const link = await ok(service.auth.admin.generateLink({ type: "signup", email, password }));
  // followed by address, not verifyOtp(): that would sign the shared service client in as this person
  await page.request.get((link as { properties: { action_link: string } }).properties.action_link, { maxRedirects: 0 });
  await signIn(page, { email, password } as User);
  await expect(page.getByRole("heading", { name: "Your company is already here" })).toBeVisible();
  await page.getByRole("button", { name: `Join ${ws.name}` }).click();
  await signedIn(page);
  const row = await ok(service.from("memberships").select("role, user_id").eq("org_id", ws.orgId).eq("role", "requester"));
  expect(row).toHaveLength(1);
  expect(problems).toEqual([]);
});

test("deleting an account asks to confirm it is you after a while", async ({ page }) => {
  const ws = await newWorkspace(), member = await addMember(ws, "agent", "Gone Soon");
  // the page believes the sign-in is eleven minutes old
  await page.clock.install({ time: Date.now() + 11 * 60_000 });
  // supabase-js tells Auth to end a session the deletion already ended, and ignores the 403
  const problems = watch(page, [/403 POST .*\/logout/]);
  await open(page, member, "/app/settings/profile");
  await settled(page);
  await page.getByRole("button", { name: "Delete my account…" }).click();
  await page.getByLabel(`Type ${member.email} to confirm`).fill(member.email);
  await page.getByRole("button", { name: "Delete my account", exact: true }).click();
  const confirm = page.getByRole("dialog", { name: "Confirm it's you" });
  await expect(confirm).toBeVisible();
  const exists = async () => (await ok(service.from("memberships").select("user_id").eq("user_id", member.id))).length;
  expect(await exists()).toBe(1);
  await confirm.getByLabel("Current password").fill(member.password);
  await confirm.getByRole("button", { name: "Confirm" }).click();
  await expect(page).toHaveURL(/\/(login)?$/);
  await expect.poll(exists).toBe(0);
  expect(problems).toEqual([]);
});
