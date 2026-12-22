import { queryOptions, useQuery, type QueryClient } from "@tanstack/react-query";
import type { NavCounts } from "@wiki/shared";
import { api } from "./api";
import { useUserActive } from "./userActivity";

const KEY = ["nav-counts"] as const;

/** 件数を取り直す間隔（ミリ秒）。ほかの人・外部のアプリ（MCP）・ワークフローによる変化は、この間隔で追いつく */
export const NAV_COUNTS_INTERVAL = 60_000;

/**
 * サイドバーとベルの件数のクエリ。1つにまとめてあるので、いくつの部品が使っても、呼び出しは間隔ごとに1回で済む。
 * 操作が無いあいだ（`active` が false）は取り直さず、前の数字を出し続ける。開いたままの画面がくり返し DB を読むと、
 * サーバーレスの DB（Neon）が自動で止まれず、使っていない時間にも費用がかかるため。操作が戻ると、すぐに取り直す。
 */
export const navCountsQuery = (active: boolean) =>
  queryOptions({
    queryKey: KEY,
    queryFn: api.navCounts,
    enabled: active,
    refetchInterval: NAV_COUNTS_INTERVAL,
    refetchOnWindowFocus: true,
  });

/** 開いている wiki の件数。読み込み中と失敗のあいだは undefined（件数なしで出す） */
export function useNavCount(name: keyof NavCounts): number | undefined {
  return useQuery(navCountsQuery(useUserActive())).data?.[name];
}

/** 件数が変わる操作のあとに読み直す */
export const invalidateNavCounts = (qc: QueryClient) => qc.invalidateQueries({ queryKey: KEY });
