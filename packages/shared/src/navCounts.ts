/** `GET /admin/w/{key}/counts`：管理画面のサイドバーとベルに出す件数。1回の呼び出しでまとめて返す */
export type NavCounts = {
  /** 未着手のタスクの数 */
  todoTasks: number;
  /** ログインしている人宛ての、未読の通知の数 */
  unreadNotifications: number;
  /** 未対応の編集リクエストがあるページの数 */
  openEditRequestPages: number;
};
