import { describe, expect, it } from "vitest";
import { contextFrom, quickActions } from "./context";

const ID = "20000000-0000-4000-a000-000000000042";

describe("contextFrom", () => {
  it("reads the record the user has open", () => {
    expect(contextFrom(`/app/tickets/${ID}`, "")).toEqual({ ticketId: ID });
    expect(contextFrom(`/app/projects/${ID}`, "")).toEqual({ projectId: ID });
    expect(contextFrom(`/app/projects/${ID}`, `?task=${ID}`)).toEqual({ taskId: ID }); // the open drawer wins
    expect(contextFrom("/app/my-work", "")).toEqual({ page: "my-work" });
    expect(contextFrom("/app", "")).toEqual({ page: "my-work" }); // Home
  });
  it("ignores pages and ids that aren't records", () => {
    expect(contextFrom("/app/tickets/new", "")).toEqual({});
    expect(contextFrom("/app/tickets", "?task=nope")).toEqual({});
  });
});

describe("quickActions", () => {
  it("offers a reply draft to staff and a follow-up to requesters on a ticket", () => {
    expect(quickActions({ ticketId: ID }, true).map((a) => a.label)).toEqual(["Summarize", "Draft a reply", "Suggest next step"]);
    expect(quickActions({ ticketId: ID }, false).map((a) => a.label)).toContain("Draft a follow-up");
    expect(quickActions({ page: "my-work" }, true).map((a) => a.label)).toEqual(["Plan my day"]);
  });
});
