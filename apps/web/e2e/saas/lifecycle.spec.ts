import { execFileSync } from "node:child_process";
import { expect, test } from "@playwright/test";
import { addMember, newWorkspace, ok, open, runId, service, settled, watch } from "./util";

test("offboard with hand-over, export, delete the workspace and restore it", async ({ page }, info) => {
  test.setTimeout(60_000);
  const ws = await newWorkspace();
  const leaver = await addMember(ws, "agent", `Lea Leaver ${runId()}`);
  const heir = await addMember(ws, "manager", `Hana Heir ${runId()}`);
  const make = async (title: string, assignee_id: string | null) => {
    const t = await ok(ws.admin.db.from("tickets").insert({ org_id: ws.orgId, requester_id: ws.admin.id, title, description: "Offboarding check" }).select("id").single()) as { id: string };
    if (assignee_id) await ok(service.from("tickets").update({ assignee_id }).eq("id", t.id));
    return t.id;
  };
  const owned = `Owned by the leaver ${runId()}`, gated = `Waiting on the leaver ${runId()}`;
  const ownedId = await make(owned, leaver.id), gatedId = await make(gated, null);
  await ok(ws.admin.db.rpc("request_approval", { p_ticket: gatedId, p_approvers: [leaver.id] }));

  const problems = watch(page);
  await open(page, ws.admin, "/app/settings/members");
  await page.getByRole("button", { name: `Remove ${leaver.name}` }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText(/[12] open tickets?/);
  await expect(dialog).toContainText("1 approval to give");
  await dialog.getByLabel("Who takes over?").selectOption(heir.id);
  await dialog.getByRole("button", { name: "Remove Lea" }).click();
  await expect(page.getByRole("button", { name: `Remove ${leaver.name}` })).toHaveCount(0);
  expect(await ok(service.from("tickets").select("assignee_id").eq("id", ownedId).single())).toEqual({ assignee_id: heir.id });
  expect(await ok(service.from("ticket_approvals").select("approver_id").eq("ticket_id", gatedId).eq("decision", "pending"))).toEqual([{ approver_id: heir.id }]);

  await page.goto("/app/settings/organization");
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export the workspace" }).click();
  const zip = info.outputPath("export.zip");
  await (await download).saveAs(zip);
  execFileSync("unzip", ["-tq", zip]); // throws on a broken archive
  const read = (name: string) => execFileSync("unzip", ["-p", zip, name], { encoding: "utf8" });
  const tickets = JSON.parse(read("json/tickets.json")) as { title: string }[];
  expect(tickets.map((t) => t.title).sort()).toEqual([owned, gated].sort());
  expect(read("csv/tickets.csv")).toContain(owned);

  await page.getByRole("button", { name: "Delete the workspace…" }).click();
  await page.getByRole("dialog").getByLabel(/to confirm/).fill(ws.name);
  await page.getByRole("dialog").getByRole("button", { name: "Delete the workspace", exact: true }).click();
  const banner = page.getByText("This workspace is read-only and will be deleted on");
  await page.goto("/app/tickets");
  await expect(banner).toBeVisible();
  const refused = await ws.admin.db.from("tickets").insert({ org_id: ws.orgId, requester_id: ws.admin.id, title: "Too late", description: "Read-only now" });
  expect(refused.error?.message).toBeTruthy();

  await page.getByRole("link", { name: "Restore it in the settings" }).click();
  // the banner's link must land where the button is
  await page.getByRole("button", { name: "Restore the workspace" }).click();
  await expect(banner).toHaveCount(0);
  await ok(ws.admin.db.from("tickets").insert({ org_id: ws.orgId, requester_id: ws.admin.id, title: "Back again", description: "Writable" }));
  await settled(page);
  expect(problems).toEqual([]);
});
