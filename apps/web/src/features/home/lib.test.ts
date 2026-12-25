import { expect, it } from "vitest";
import type { Ticket } from "../../lib/types";
import type { WorkTask } from "../work/data";
import { comingUp } from "./lib";

const tk = (id: string, resolution_due: string | null, status = "assigned") => ({ id, resolution_due, status }) as Ticket;
const task = (id: string, due_date: string | null, status = "todo") => ({ id, due_date, status }) as WorkTask;

it("leaves out what Needs you shows, and keeps everything else once", () => {
  // Wednesday
  const g = comingUp(
    [tk("late", "2026-12-22T10:00:00"), tk("today", "2026-12-23T18:00:00"), tk("fri", "2026-12-25T10:00:00"), tk("none", null), tk("asked", "2026-12-20T10:00:00", "pending_user")],
    [task("overdue", "2026-12-22"), task("t-today", "2026-12-23"), task("thu", "2026-12-24"), task("next", "2027-01-10"), task("done", "2026-12-24", "done")], "2026-12-23");
  const ids = Object.fromEntries([...g].map(([k, l]) => [k, l.map((x) => ("ticket" in x ? x.ticket.id : x.task.id))]));
  expect(ids).toEqual({ today: ["t-today"], week: ["thu", "fri"], later: ["next"], none: ["none"], waiting: ["asked"] });
});
