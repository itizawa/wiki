import type { QueryClient } from "@tanstack/react-query";
import { currentWikiKey } from "./api";
import { invalidateNavCounts } from "./navCounts";

/**
 * タスクの、画面をまたいで使うもの（クエリのキー、リンク）。
 * 状態や担当者を変えたあとは `invalidateTasks` で、一覧・詳細と、サイドバーの件数をまとめて読み直す。
 * 完了にすると止めていたワークフローの実行が動くので、実行の履歴（`["workflow-runs"]`）も読み直す。
 */
export const taskKeys = {
  all: () => ["tasks"] as const,
  list: (filter: unknown) => ["tasks", "list", filter] as const,
  detail: (id: string) => ["tasks", "detail", id] as const,
};

export const invalidateTasks = (qc: QueryClient) => {
  void qc.invalidateQueries({ queryKey: ["workflow-runs"] });
  void invalidateNavCounts(qc);
  return qc.invalidateQueries({ queryKey: taskKeys.all() });
};

/** 開いている wiki の、タスクの詳細へのリンク。 */
export function taskLink(taskId: string) {
  return { to: "/w/$wikiKey/tasks/$taskId", params: { wikiKey: currentWikiKey(), taskId } } as const;
}
