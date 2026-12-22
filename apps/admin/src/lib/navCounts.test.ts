import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "./api";
import { NAV_COUNTS_INTERVAL, navCountsQuery } from "./navCounts";

// TanStack Query は、読み込んだときに window が無いと、サーバーとみなして取り直しのタイマーを動かさない
vi.hoisted(() => vi.stubGlobal("window", globalThis));

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("何か所で使っても間隔ごとに1回だけ取り、離席のあいだは止めて数字を残し、戻ったらすぐ取り直す", async () => {
  const fetchCounts = vi.spyOn(api, "navCounts").mockResolvedValue({ todoTasks: 2, unreadNotifications: 0, openEditRequestPages: 1 });
  const client = new QueryClient();
  const observers = [1, 2, 3].map(() => new QueryObserver(client, navCountsQuery(true)));
  const stops = observers.map((o) => o.subscribe(() => {}));
  await vi.advanceTimersByTimeAsync(0);
  expect(fetchCounts).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(NAV_COUNTS_INTERVAL * 2 + 100);
  expect(fetchCounts).toHaveBeenCalledTimes(3);

  for (const o of observers) o.setOptions(navCountsQuery(false));
  await vi.advanceTimersByTimeAsync(NAV_COUNTS_INTERVAL * 60);
  expect(fetchCounts).toHaveBeenCalledTimes(3);
  expect(observers[0]!.getCurrentResult().data?.todoTasks).toBe(2);

  for (const o of observers) o.setOptions(navCountsQuery(true));
  await vi.advanceTimersByTimeAsync(0);
  expect(fetchCounts).toHaveBeenCalledTimes(4);
  for (const stop of stops) stop();
});
