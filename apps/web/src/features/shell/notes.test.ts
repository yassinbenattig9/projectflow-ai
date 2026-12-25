import { expect, it } from "vitest";
import type { Notification } from "../../lib/types";
import { groupNotes, noteLink } from "./notes";

const n = (id: string, entity_id: string | null, read = false) => ({ id, entity_type: entity_id && "ticket", entity_id, type: "x", title: id, read_at: read ? "2026-01-01" : null }) as unknown as Notification;

it("groups by record, keeps the newest first and counts what is unread", () => {
  const g = groupNotes([n("a", "T1"), n("b", null), n("c", "T1", true), n("d", "T2"), n("e", null)]);
  expect(g.map((x) => [x.latest.id, x.ids, x.unread])).toEqual([["a", ["a", "c"], 1], ["b", ["b"], 1], ["d", ["d"], 1], ["e", ["e"], 1]]);
});
it("opens a task on Home and leads nowhere for plain news", () => {
  expect(noteLink({ entity_type: "task", entity_id: "1", type: "task_assigned" })).toBe("/app?task=1");
  expect(noteLink({ entity_type: null, entity_id: null, type: "workspace_deletion" })).toBeNull();
});
