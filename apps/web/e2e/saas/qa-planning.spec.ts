// Planning, driven through the screens: template, sub-tasks, checklist, blockers, undo, repeats, sprint, timeline, workload,
// bulk edit, saved views, live board, files and a requester's project going to approval.
import { expect, test, type Page } from "@playwright/test";
import { day, world, type World } from "./qa-seed";
import { open, ok, runId, service, settled, watch, type User } from "./util";

test.describe.configure({ mode: "default" });
let w: World;
test.beforeAll(async () => { test.setTimeout(90_000); w = await world(); });

const tasksOf = async (cols = "id, title, parent_id, status, start_date, due_date") =>
  await ok(service.from("tasks").select(cols).eq("org_id", w.ws.orgId)) as unknown as Record<string, any>[];
const row = async (title: string) => (await tasksOf()).find((x) => x.title === title)!;
async function addTask(title: string, more: Record<string, unknown> = {}, assignee?: User) {
  const t = await ok(w.admin.db.from("tasks").insert({ org_id: w.ws.orgId, created_by: w.admin.id, title, ...more }).select("id").single()) as { id: string };
  if (assignee) await ok(w.admin.db.rpc("assign_tasks", { p_tasks: [t.id], p_user: assignee.id }));
  return t.id;
}
const drawer = async (page: Page, id: string, user: User = w.admin) => {
  await open(page, user, `/app/work/list?task=${id}`);
  const d = page.getByRole("dialog").first();
  await expect(d.getByRole("textbox", { name: "Task title" })).toBeVisible();
  return d;
};
const more = async (page: Page, item: string) => { await page.getByRole("button", { name: "More actions" }).click(); await page.getByRole("menuitem", { name: item }).click(); };

test("new project from a template", async ({ page }) => {
  const problems = watch(page);
  await open(page, w.manager, "/app/projects/new");
  await page.getByLabel("Project name").fill("Spring campaign");
  await page.getByText("Marketing campaign", { exact: true }).click();
  await page.getByRole("button", { name: "Create project" }).click();
  await expect(page).toHaveURL(/\/app\/projects\/[0-9a-f-]{36}/);
  await expect(page.getByRole("heading", { name: "Spring campaign" })).toBeVisible();
  await expect(page.getByRole("table").locator("tbody tr").first()).toBeVisible();
  expect(await page.getByRole("table").locator("tbody tr").count()).toBe(13);
  expect(problems).toEqual([]);
});

test("sub-tasks: add, promote, demote, checklist to sub-task, blocker", async ({ page }) => {
  test.setTimeout(60_000);
  const main = `Main ${runId()}`, child = `Child ${runId()}`, other = `Other ${runId()}`, item = `Item ${runId()}`;
  const mainId = await addTask(main);
  await addTask(other);
  const problems = watch(page);
  let d = await drawer(page, mainId);
  await d.getByRole("textbox", { name: "New sub-task" }).fill(child);
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await row(child))?.parent_id).toBe(mainId);

  d = await drawer(page, (await row(child)).id);
  await more(page, "Make it a task of its own");
  await expect.poll(async () => (await row(child)).parent_id).toBeNull();
  await more(page, "Make it a sub-task of…");
  await page.getByRole("searchbox", { name: "Find the main task" }).fill(main);
  await page.getByRole("list", { name: "Tasks found" }).getByRole("button", { name: main }).click();
  await expect.poll(async () => (await row(child)).parent_id).toBe(mainId);

  d = await drawer(page, mainId);
  await d.getByRole("button", { name: "Checklist", exact: true }).click();
  await d.getByRole("textbox", { name: "New checklist item" }).fill(item);
  await page.keyboard.press("Enter");
  await d.getByRole("button", { name: `Turn into a sub-task: ${item}` }).click();
  await expect.poll(async () => (await row(item))?.parent_id).toBe(mainId);

  await d.getByRole("button", { name: "Blocked by", exact: true }).click();
  await d.getByRole("searchbox", { name: "Find a task that must finish first" }).fill(other);
  await d.getByRole("list", { name: "Tasks found" }).getByRole("button", { name: other }).click();
  await expect(d.getByRole("button", { name: `Remove blocker ${other}` })).toBeVisible();
  await expect(d.getByText("isn't done yet", { exact: false })).toBeVisible();
  expect(problems).toEqual([]);
});

test("undo a delete, a move to another project and an edit", async ({ page }) => {
  test.setTimeout(60_000);
  const title = `Undo me ${runId()}`;
  const id = await addTask(title);
  const problems = watch(page);
  const undo = () => page.getByRole("button", { name: /^Undo (⌘|Ctrl)/ }).click();
  await drawer(page, id);
  await more(page, "Delete task");
  await expect(page.getByText(`“${title}” deleted`)).toBeVisible();
  await undo();
  await expect(page.getByRole("table").getByRole("button", { name: title })).toBeVisible();
  expect((await row(title))?.id).toBe(id);

  await page.getByRole("checkbox", { name: `Select ${title}` }).check();
  await page.getByRole("combobox", { name: "Set priority" }).selectOption("high");
  await expect.poll(async () => (await ok(service.from("tasks").select("priority").eq("id", id).single()) as any).priority).toBe("high");
  await undo();
  await expect.poll(async () => (await ok(service.from("tasks").select("priority").eq("id", id).single()) as any).priority).toBe("normal");

  await page.getByRole("checkbox", { name: `Select ${title}` }).check();
  await page.getByRole("combobox", { name: "Move to project" }).selectOption(w.projectId);
  const project = async () => (await ok(service.from("tasks").select("project_id").eq("id", id).single()) as any).project_id;
  await expect.poll(project).toBe(w.projectId);
  await undo();
  await expect.poll(project).toBeNull();
  expect(problems).toEqual([]);
});

test("bulk edit changes every selected task", async ({ page }) => {
  const stem = `Bulk ${runId()}`;
  await addTask(`${stem} a`); await addTask(`${stem} b`);
  const problems = watch(page);
  await open(page, w.admin, `/app/work/list?q=${encodeURIComponent(stem)}`);
  await page.getByRole("checkbox", { name: "Select all tasks" }).check();
  await page.getByRole("combobox", { name: "Add assignee" }).selectOption(w.agent.id);
  await expect.poll(async () => (await ok(service.from("task_assignees").select("task_id").eq("org_id", w.ws.orgId).eq("user_id", w.agent.id).in("task_id", (await tasksOf()).filter((x) => x.title.startsWith(stem)).map((x) => x.id))) as unknown[]).length).toBe(2);
  await page.getByRole("combobox", { name: "Set status" }).selectOption("done");
  await expect.poll(async () => (await tasksOf()).filter((x) => x.title.startsWith(stem)).map((x) => x.status)).toEqual(["done", "done"]);
  expect(problems).toEqual([]);
});

test("a repeating task makes the next one, on completion and from the job", async ({ page }) => {
  const title = `Weekly ${runId()}`;
  const id = await addTask(title, { due_date: day(0) });
  const problems = watch(page);
  const d = await drawer(page, id);
  await d.getByRole("button", { name: "Repeat", exact: true }).click();
  await d.getByRole("combobox", { name: "Repeat" }).selectOption("week");
  await expect.poll(async () => (await ok(service.from("task_repeats").select("freq").eq("task_id", id)) as unknown[]).length).toBe(1);
  await d.getByRole("combobox", { name: "Status" }).selectOption("done");
  await expect.poll(async () => (await row(title)).status !== undefined && (await tasksOf()).filter((x) => x.title === title).length).toBeGreaterThan(0);
  // due today and done today: the next one waits for the date to pass, which the server job notices
  expect((await tasksOf()).filter((x) => x.title === title)).toHaveLength(1);
  await ok(service.from("tasks").update({ due_date: day(-1) }).eq("id", id));
  await ok(service.rpc("run_recurring", { p_limit: 200 }));
  await expect.poll(async () => (await tasksOf()).filter((x) => x.title === title).map((x) => x.status).sort()).toEqual(["done", "todo"]);
  expect((await tasksOf()).find((x) => x.title === title && x.status === "todo")!.due_date).toBe(day(6));
  expect(problems).toEqual([]);
});

test("sprint: plan, start, burndown, close with leftovers", async ({ page }) => {
  test.setTimeout(60_000);
  const problems = watch(page);
  await open(page, w.manager, `/app/projects/${w.projectId}?tab=sprints`);
  await page.getByRole("button", { name: /New sprint|Create sprint/ }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Sprint 1");
  await page.getByRole("dialog").getByRole("button", { name: "Create sprint" }).click();
  const sprint = page.getByRole("region", { name: "Sprint 1" });
  await expect(sprint).toBeVisible();
  const backlog = page.getByRole("region", { name: /^Backlog/ });
  for (let i = 1; i <= 2; i++) {
    await backlog.getByRole("button", { name: /^Add / }).first().click();
    await expect(sprint.getByRole("listitem")).toHaveCount(i);
  }
  await sprint.getByRole("button", { name: "Start sprint" }).click();
  await expect(sprint.getByText("Running")).toBeVisible();
  await expect(sprint.locator("figure svg").first()).toBeVisible();
  await expect(sprint.getByText("2 left.", { exact: false })).toBeVisible();
  await sprint.getByRole("button", { name: "Close sprint" }).click();
  const dialog = page.getByRole("dialog", { name: /Close/ });
  await expect(dialog).toContainText("0 tasks done, 2 not finished");
  await dialog.getByRole("button", { name: "Close sprint" }).click();
  await expect(page.getByRole("region", { name: "Velocity" })).toContainText("Sprint 1");
  expect(await ok(service.from("tasks").select("id").eq("project_id", w.projectId).not("sprint_id", "is", null).neq("status", "done"))).toEqual([]);
  expect(problems).toEqual([]);
});

test("timeline: drag a bar, resize it, shift what waits on it, save the plan", async ({ page }) => {
  test.setTimeout(60_000);
  const problems = watch(page);
  const { project } = { project: await ok(w.admin.db.rpc("project_create", { p_org: w.ws.orgId, p_title: `Timeline ${runId()}`, p_start: day(0) })) as string };
  const monday = (n: number) => { const d = new Date(); d.setDate(d.getDate() + ((8 - d.getDay()) % 7 || 7) + n); return d.toISOString().slice(0, 10); };
  const a = await addTask("Lay the cables", { project_id: project, start_date: monday(0), due_date: monday(1) });
  const b = await addTask("Test the cables", { project_id: project, start_date: monday(2), due_date: monday(3) });
  await ok(w.admin.db.from("task_dependencies").insert({ org_id: w.ws.orgId, task_id: b, blocked_by: a }));
  const dates = async (id: string) => await ok(service.from("tasks").select("start_date, due_date").eq("id", id).single()) as { start_date: string; due_date: string };
  await open(page, w.admin, `/app/projects/${project}?tab=timeline`);
  await page.getByRole("button", { name: "Save this plan as reference" }).click();
  await expect(page.getByRole("button", { name: "Save the plan again" })).toBeVisible();
  const bar = page.getByRole("button", { name: /^Lay the cables:/ });
  const drag = async (fromRight: number | null, days: number) => {
    await bar.scrollIntoViewIfNeeded();
    const box = (await bar.boundingBox())!;
    const x = fromRight === null ? box.x + box.width / 2 : box.x + box.width - fromRight, y = box.y + box.height / 2;
    await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + days * 34, y, { steps: 8 }); await page.mouse.up();
  };
  // resize the end by two days: the task that waits on it must be offered a new date
  await drag(3, 2);
  const dialog = page.getByRole("dialog", { name: "1 tasks wait on this one" }).or(page.getByRole("dialog", { name: /wait/ }));
  await dialog.getByRole("button", { name: "Move all 2" }).click();
  await expect.poll(async () => (await dates(a)).due_date).toBe(monday(3));
  expect((await dates(a)).start_date).toBe(monday(0));
  expect((await dates(b)).start_date > monday(3)).toBe(true);
  await page.getByRole("button", { name: /^Undo (⌘|Ctrl)/ }).click();
  await expect.poll(async () => (await dates(b)).start_date).toBe(monday(2));
  // drag the whole bar one day earlier: nothing downstream has to move
  await drag(null, -1);
  await expect.poll(async () => (await dates(a)).start_date).not.toBe(monday(0));
  expect(problems).toEqual([]);
});

test("workload shows leave and gives a task to someone else", async ({ page }) => {
  const problems = watch(page);
  const title = `Loaded ${runId()}`;
  const id = await addTask(title, { due_date: day(9), start_date: day(3), estimate_hours: 8 }, w.agent);
  await ok(service.from("leave_requests").insert({ org_id: w.ws.orgId, user_id: w.agent.id, starts_on: day(3), ends_on: day(7), status: "approved", decided_by: w.admin.id, decided_at: new Date().toISOString() }));
  await open(page, w.manager, "/app/workload");
  const line = page.getByRole("row").filter({ hasText: "Agathe" });
  await expect(line).toBeVisible();
  await expect(line.getByRole("button").nth(1)).toContainText("of 0 h"); // on leave all week: no hours to give
  let cells = 0;
  for (const cell of await line.getByRole("button").all()) {
    await cell.click();
    cells++;
    if (await page.getByRole("button", { name: `Give “${title}” to…` }).count()) break;
  }
  expect(cells).toBeGreaterThan(0);
  await page.getByRole("button", { name: `Give “${title}” to…` }).click();
  await page.getByRole("menuitem", { name: w.manager.name }).click();
  await expect.poll(async () => (await ok(service.from("task_assignees").select("user_id").eq("task_id", id)) as any[]).map((r) => r.user_id)).toEqual([w.manager.id]);
  expect(problems).toEqual([]);
});

test("a saved view is shared with a colleague and opens by default", async ({ page }) => {
  test.setTimeout(60_000);
  const name = `Urgent ${runId()}`;
  const problems = watch(page);
  await open(page, w.admin, "/app/work/list?priority=high");
  await page.getByRole("button", { name: "Views" }).click();
  await page.getByRole("button", { name: "Save this view…" }).click();
  await page.getByRole("dialog").getByLabel("Name").fill(name);
  await page.getByLabel("Share it with the workspace").check();
  await page.getByRole("dialog").getByRole("button", { name: "Save view" }).click();
  await expect(page.getByText("View saved")).toBeVisible();
  await open(page, w.agent, "/app/work/list");
  await page.getByRole("button", { name: "Views" }).click();
  await page.getByRole("button", { name: `Open “${name}” by default` }).click();
  await expect(page.getByRole("button", { name: `“${name}” opens by default. Stop` })).toBeVisible();
  await page.goto("/app/work/list");
  await expect(page).toHaveURL(/priority=high/);
  expect(problems).toEqual([]);
});

test("the board updates live in a second browser", async ({ page, browser }) => {
  const title = `Live ${runId()}`;
  const id = await addTask(title);
  const other = await (await browser.newContext()).newPage();
  const problems = watch(other);
  await open(other, w.agent, "/app/board");
  await settled(other);
  const column = (name: string) => other.getByRole("region", { name: new RegExp(`^${name}`) });
  await expect(column("To do").getByText(title)).toBeVisible();
  const d = await drawer(page, id);
  await d.getByRole("combobox", { name: "Status" }).selectOption("in_progress");
  await expect(column("In progress").getByText(title)).toBeVisible({ timeout: 15_000 });
  expect(problems).toEqual([]);
  await other.context().close();
});

test("a file can be attached to a task and listed", async ({ page }) => {
  const id = await addTask(`Files ${runId()}`);
  const problems = watch(page);
  const d = await drawer(page, id);
  await d.locator('input[type="file"]').first().setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("hello") });
  await expect(d.getByText("notes.txt", { exact: true })).toBeVisible();
  await expect.poll(async () => (await ok(service.from("attachments").select("id").eq("org_id", w.ws.orgId)) as unknown[]).length).toBe(1);
  expect(problems).toEqual([]);
});

test("a requester's project is sent for approval, then approved and started", async ({ page }) => {
  test.setTimeout(60_000);
  const title = `Request ${runId()}`;
  const problems = watch(page);
  await open(page, w.requester, "/app/projects/new");
  await page.getByLabel("Project name").fill(title);
  await page.getByRole("button", { name: "Create project" }).click();
  await expect(page).toHaveURL(/\/app\/projects\/[0-9a-f-]{36}/);
  const url = new URL(page.url()).pathname;
  // a requester's project goes to the managers as soon as it is asked for
  await expect(page.getByText("A manager decides before work starts.")).toBeVisible();
  await open(page, w.manager, url);
  await page.getByRole("button", { name: "Approve and start" }).click();
  await expect(page.getByText("Approved. The project has started.")).toBeVisible();
  await expect.poll(async () => (await ok(service.from("projects").select("status").eq("title", title).single()) as any).status).toBe("in_progress");
  expect(problems).toEqual([]);
});
