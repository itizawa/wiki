import type { QueryClient } from "@tanstack/react-query";
import { invalidateNavCounts } from "./navCounts";

/**
 * 通知の、画面をまたいで使うもの（クエリのキー）。
 * 既読にしたあとは `invalidateNotifications` で、一覧と未読の数をまとめて読み直す。
 */
export const notificationKeys = {
  all: () => ["notifications"] as const,
  list: () => ["notifications", "list"] as const,
};

/** 既読にしたあとに、一覧と未読の数を読み直す */
export const invalidateNotifications = (qc: QueryClient) => {
  void invalidateNavCounts(qc);
  return qc.invalidateQueries({ queryKey: notificationKeys.all() });
};

/** ベルのボタンの名前（読み上げとツールチップ）。数字だけでは何の数か分からないので、言葉で添える */
export function bellLabel(unread: number | undefined): string {
  return unread ? `通知（未読 ${unread > 99 ? "99 件以上" : `${unread} 件`}）` : "通知";
}
