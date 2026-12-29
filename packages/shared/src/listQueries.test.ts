import { describe, expect, it } from "vitest";
import { z } from "zod";
import { NOTIFICATIONS_LIMIT_DEFAULT, NOTIFICATIONS_LIMIT_MAX, notificationsQuery } from "./notification";
import { csvQuery } from "./query";
import { TASKS_LIMIT_DEFAULT, TASKS_LIMIT_MAX, tasksQuery, updateTaskInput } from "./task";

const USER = "123e4567-e89b-42d3-a456-426614174000";

describe("csvQuery（カンマ区切りの値）", () => {
  const query = csvQuery(z.enum(["a", "b", "c"]), 2);
  it("配列にし、空の要素は捨てる", () => {
    expect(query.parse("a,b")).toEqual(["a", "b"]);
    expect(query.parse(",a,,")).toEqual(["a"]);
  });
  it("1つも無い・多すぎる・知らない値は受けない", () => {
    for (const bad of ["", ",", "a,b,c", "a,x"]) expect(query.safeParse(bad).success, bad).toBe(false);
  });
});

describe("tasksQuery（タスクの一覧）", () => {
  it("省いたときは、新しい順に既定の件数", () => {
    expect(tasksQuery.parse({})).toEqual({ order: "desc", limit: TASKS_LIMIT_DEFAULT });
  });
  it("状態と担当者（担当者なしを含む）を、カンマ区切りで受ける", () => {
    expect(tasksQuery.parse({ status: "todo,done", assignee: `none,${USER}`, order: "asc" })).toMatchObject({ status: ["todo", "done"], assignee: ["none", USER], order: "asc" });
    expect(tasksQuery.parse({ status: "todo,,in_progress,done," }).status).toEqual(["todo", "in_progress", "done"]);
    for (const bad of [{ status: "" }, { status: "x" }, { status: "todo,todo,todo,todo" }, { assignee: "sakura" }]) expect(tasksQuery.safeParse(bad).success).toBe(false);
  });
  it("件数は1から上限まで（問い合わせの文字のままでよい）", () => {
    expect(tasksQuery.parse({ limit: String(TASKS_LIMIT_MAX) }).limit).toBe(TASKS_LIMIT_MAX);
    expect(tasksQuery.parse({ limit: "1" }).limit).toBe(1);
    for (const limit of ["0", String(TASKS_LIMIT_MAX + 1), "1.5", "x"]) expect(tasksQuery.safeParse({ limit }).success, limit).toBe(false);
  });
});

describe("updateTaskInput（タスクの変更）", () => {
  it("状態か担当者（null で外す）のどちらかがあればよい", () => {
    expect(updateTaskInput.safeParse({ status: "done" }).success).toBe(true);
    expect(updateTaskInput.safeParse({ assigneeId: USER }).success).toBe(true);
    expect(updateTaskInput.parse({ assigneeId: null })).toEqual({ assigneeId: null });
    expect(updateTaskInput.safeParse({}).success).toBe(false);
  });
});

describe("notificationsQuery（通知の一覧）", () => {
  it("未読だけの指定は、文字の true / false で受ける", () => {
    expect(notificationsQuery.parse({})).toEqual({ limit: NOTIFICATIONS_LIMIT_DEFAULT });
    expect(notificationsQuery.parse({ unread: "true" }).unread).toBe(true);
    expect(notificationsQuery.parse({ unread: "false" }).unread).toBe(false);
    expect(notificationsQuery.safeParse({ unread: "1" }).success).toBe(false);
  });
  it("件数は1から上限まで", () => {
    expect(notificationsQuery.parse({ limit: "1" }).limit).toBe(1);
    expect(notificationsQuery.parse({ limit: String(NOTIFICATIONS_LIMIT_MAX) }).limit).toBe(NOTIFICATIONS_LIMIT_MAX);
    for (const limit of ["0", String(NOTIFICATIONS_LIMIT_MAX + 1), "1.5"]) expect(notificationsQuery.safeParse({ limit }).success, limit).toBe(false);
  });
});
