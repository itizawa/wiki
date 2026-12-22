import type { NavCounts } from "@wiki/shared";
import { Hono } from "hono";
import { countPagesWithOpenEditRequests } from "../editRequests/service";
import type { AppEnv } from "../env";
import { countUnreadNotifications } from "../notifications/service";
import { countTodoTasks } from "../tasks/service";

/**
 * /admin/w/{key}/counts：サイドバーとベルに出す件数をまとめて返す。その wiki のメンバーなら誰でも読める（未読の通知は本人の分だけ）。
 * 管理画面を使っているあいだ、くり返し呼ばれる
 */
export const navCountRoutes = new Hono<AppEnv>().get("/", async (c) => {
  const { db } = c.get("deps");
  const wikiId = c.get("wiki").id;
  const [todoTasks, unreadNotifications, openEditRequestPages] = await Promise.all([
    countTodoTasks(db, wikiId),
    countUnreadNotifications(db, wikiId, c.get("user").id),
    countPagesWithOpenEditRequests(db, wikiId),
  ]);
  return c.json({ todoTasks, unreadNotifications, openEditRequestPages } satisfies NavCounts);
});
