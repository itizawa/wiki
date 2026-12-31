import { describe, expect, it, vi } from "vitest";
import { PRUNE_CRON } from "./prune";
import { CRON_MARK_KEYS, CRON_RECHECK_KEY, tick, type CronMarkStore, type Env, type TickResult } from "./tick";

const env: Env = {
  API_ORIGIN: "https://api.test",
  CRON_TOKEN: "t",
  SITE_DEPLOY_HOOK_URL: "https://hooks.test/deploy",
  NOTIFY_WEBHOOK_URL: "https://hooks.test/notify",
};

const TICK = "https://api.test/internal/tick";
const HOOK = "https://hooks.test/deploy";
const NOTIFY = "https://hooks.test/notify";
const NO_NEXT = { drafts: null, scheduled: null, build: null, workflow: null, autoPublish: null };
const idle = {
  drafts: { promoted: [], skipped: 0, failed: [] },
  run: { done: [], retrying: [], failed: [] },
  workflow: { done: [], retrying: [], skipped: [], failed: [] },
  build: { trigger: false, reason: "no_changes" },
  next: NO_NEXT,
};

function fakeFetch(responses: Record<string, unknown>, failing: string[] = []) {
  const calls: { url: string; body?: string; auth?: string | null }[] = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, body: init?.body as string | undefined, auth: new Headers(init?.headers).get("authorization") });
    if (failing.includes(url)) return new Response("{}", { status: 500 });
    return new Response(JSON.stringify(responses[url] ?? {}), { status: 200 });
  }) as typeof fetch;
  return { impl, calls };
}

/** 印を持つ KV の代わり。puts / deletes に、書いたキーを順に残す */
function fakeKv(initial: Partial<Record<keyof typeof CRON_MARK_KEYS, Date>> = {}) {
  const data = new Map<string, string>();
  for (const [kind, at] of Object.entries(initial)) {
    data.set(CRON_MARK_KEYS[kind as keyof typeof CRON_MARK_KEYS], JSON.stringify({ at: at.toISOString() }));
  }
  const puts: string[] = [];
  const deletes: string[] = [];
  const store: CronMarkStore = {
    get: async (key) => data.get(key) ?? null,
    put: async (key, value) => {
      puts.push(key);
      data.set(key, value);
    },
    delete: async (key) => {
      deletes.push(key);
      data.delete(key);
    },
  };
  /** 印の時刻（種類 → ISO）。無い印は入らない */
  const marks = () =>
    Object.fromEntries(
      Object.entries(CRON_MARK_KEYS)
        .filter(([, key]) => data.has(key))
        .map(([kind, key]) => [kind, (JSON.parse(data.get(key)!) as { at: string }).at]),
    );
  return { store, data, puts, deletes, marks };
}

/** 実行した（API を呼んだ）回の結果として読む */
function ran(r: TickResult) {
  if (r.skipped) throw new Error("expected the tick to call the API");
  return r;
}

// いまより先の時刻にしておく（印の時刻は、起きた時刻と予定の時刻の遅い方と比べる）。印に関係なく DB を見る回（6時間に1回）ではない
const AT = new Date("2099-01-01T00:05:00.000Z");
const minutes = (n: number) => new Date(AT.getTime() + n * 60_000);
/** AT から、次に印に関係なく DB を見る回（06:00）までの分 */
const CHECK = 355;

describe("tick", () => {
  it("asks the API for one run, then triggers the deploy hook when a build is due", async () => {
    const { impl, calls } = fakeFetch({
      [TICK]: { ...idle, run: { done: ["a"], retrying: [], failed: [] }, build: { trigger: true, buildId: "b", contentHash: "h", attempts: 1 } },
    });
    const r = ran(await tick(env, impl));
    expect(r.deployed).toBe(true);
    expect(r.run.done).toEqual(["a"]);
    // 下書き・予約・ビルドの3つを、1回の呼び出しにまとめている
    expect(calls.map((c) => c.url)).toEqual([TICK, HOOK, "https://api.test/internal/builds/b/triggered"]);
    expect(calls[0]!.auth).toBe("Bearer t");
    expect(JSON.parse(calls[0]!.body!)).toEqual({ debounceSec: 120 });
    expect(calls.at(-1)!.auth).toBe("Bearer t");
  });

  it("notifies final failures and does not deploy while debouncing", async () => {
    const { impl, calls } = fakeFetch({
      [TICK]: {
        ...idle,
        run: { done: [], retrying: [], failed: [{ id: "x", error: "boom", wikiName: "開発ノート" }] },
        build: { trigger: false, reason: "debouncing" },
      },
    });
    const r = ran(await tick(env, impl));
    expect(r.deployed).toBe(false);
    const notify = calls.find((c) => c.url === NOTIFY)!;
    // 通知先は全体で1つなので、どの wiki の予約かが分かる
    expect(JSON.parse(notify.body!).text).toContain("【開発ノート】x: boom");
    expect(calls.some((c) => c.url === HOOK)).toBe(false);
  });

  it("notifies the workflow runs that failed for good, once, with the wiki name, the page title and the reason", async () => {
    const { impl, calls } = fakeFetch({
      [TICK]: { ...idle, workflow: { ...idle.workflow, failed: [{ id: "r1", error: "認証に失敗した", wikiName: "開発ノート", pageTitle: "はじめに" }] } },
    });
    ran(await tick(env, impl));
    const notices = calls.filter((c) => c.url === NOTIFY).map((c) => JSON.parse(c.body!).text as string);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain("ワークフローの実行に失敗しました");
    expect(notices[0]).toContain("【開発ノート】「はじめに」: 認証に失敗した");
    // 失敗の無い回は、通知しない
    const quiet = fakeFetch({ [TICK]: idle });
    ran(await tick(env, quiet.impl));
    expect(quiet.calls.some((c) => c.url === NOTIFY)).toBe(false);
  });

  it("keeps going when the notification of a workflow failure does not go through", async () => {
    const { impl, calls } = fakeFetch(
      {
        [TICK]: {
          ...idle,
          workflow: { ...idle.workflow, failed: [{ id: "r1", error: "boom", wikiName: "開発ノート", pageTitle: "はじめに" }] },
          build: { trigger: true, buildId: "b", contentHash: "h", attempts: 1 },
        },
      },
      [NOTIFY],
    );
    const r = ran(await tick(env, impl));
    expect(r.deployed).toBe(true);
    expect(calls.map((c) => c.url)).toContain("https://api.test/internal/builds/b/triggered");
  });

  it("works with an API that does not return the workflow yet", async () => {
    const { workflow: _w, ...old } = idle;
    const { impl } = fakeFetch({ [TICK]: { ...old, next: { drafts: null, scheduled: null, build: null } } });
    expect(ran(await tick(env, impl)).workflow).toBeNull();
  });

  it("passes on what the API did with the drafts (null when that step failed)", async () => {
    const promoted = fakeFetch({ [TICK]: { ...idle, drafts: { promoted: ["page1"], skipped: 1, failed: [] } } });
    expect(ran(await tick(env, promoted.impl)).drafts).toEqual({ promoted: ["page1"], skipped: 1, failed: [] });

    const failed = fakeFetch({ [TICK]: { ...idle, drafts: null, build: { trigger: true, buildId: "b", contentHash: "h", attempts: 1 } } });
    const r = ran(await tick(env, failed.impl));
    expect(r.drafts).toBeNull();
    expect(r.deployed).toBe(true);
  });

  const failingHook = (attempts: number) =>
    fakeFetch({ [TICK]: { ...idle, build: { trigger: true, buildId: "b", contentHash: "h", attempts }, next: { ...NO_NEXT, build: AT.toISOString() } } }, [HOOK]);

  it("leaves the build untriggered when the deploy hook fails, so that the next run asks again", async () => {
    const { impl, calls } = failingHook(1);
    await expect(tick(env, impl)).rejects.toThrow("deploy hook failed: 500");
    expect(calls.some((c) => c.url.endsWith("/triggered"))).toBe(false);
    expect(calls.some((c) => c.url === NOTIFY)).toBe(false);
  });

  it("notifies once, on the third failure in a row", async () => {
    const notified = async (attempts: number) => {
      const { impl, calls } = failingHook(attempts);
      await expect(tick(env, impl)).rejects.toThrow("deploy hook failed: 500");
      return calls.filter((c) => c.url === NOTIFY).map((c) => JSON.parse(c.body!).text as string);
    };
    expect(await notified(2)).toEqual([]);
    const [text, ...rest] = await notified(3);
    expect(rest).toEqual([]);
    expect(text).toContain("公開サイトのビルドを起動できませんでした");
    expect(text).toContain("deploy hook failed: 500");
    expect(await notified(4)).toEqual([]);
  });
});

describe("tick with marks in KV", () => {
  it("calls the API when the workflow mark is due, clears it, and writes the next time back", async () => {
    const kv = fakeKv({ workflow: AT });
    const { impl, calls } = fakeFetch({ [TICK]: { ...idle, next: { ...NO_NEXT, workflow: minutes(10).toISOString() } } });
    expect(ran(await tick({ ...env, CRON_MARKS: kv.store }, impl, AT)).skipped).toBe(false);
    expect(calls.map((c) => c.url)).toEqual([TICK]);
    expect(kv.deletes).toContain(CRON_MARK_KEYS.workflow);
    expect(kv.marks().workflow).toBe(minutes(10).toISOString());
    expect(CRON_MARK_KEYS.workflow).toBe("cron:workflow");
  });

  it("does not call the API for a workflow mark that is not due yet", async () => {
    const kv = fakeKv({ workflow: minutes(30) });
    const { impl, calls } = fakeFetch({ [TICK]: idle });
    expect((await tick({ ...env, CRON_MARKS: kv.store }, impl, AT)).skipped).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it("calls the API every time when there is no KV binding (local development)", async () => {
    const { impl, calls } = fakeFetch({ [TICK]: idle });
    expect((await tick(env, impl, AT)).skipped).toBe(false);
    expect((await tick(env, impl, minutes(5))).skipped).toBe(false);
    expect(calls.map((c) => c.url)).toEqual([TICK, TICK]);
  });

  it("ignores the marks when told to (wrangler dev, where the local API writes no marks)", async () => {
    const kv = fakeKv();
    const { impl, calls } = fakeFetch({ [TICK]: idle });
    expect((await tick({ ...env, CRON_MARKS: kv.store, IGNORE_CRON_MARKS: "1" }, impl, AT)).skipped).toBe(false);
    expect(calls.map((c) => c.url)).toEqual([TICK]);
  });

  it("does not call the API when there is no mark", async () => {
    const kv = fakeKv();
    const { impl, calls } = fakeFetch({ [TICK]: idle });
    expect(await tick({ ...env, CRON_MARKS: kv.store }, impl, AT)).toEqual({ skipped: true });
    expect(calls).toEqual([]);
    expect(kv.puts).toEqual([]);
    expect(kv.deletes).toEqual([]);
  });

  it("does not call the API while every mark is still in the future", async () => {
    const kv = fakeKv({ drafts: minutes(1), scheduled: minutes(60 * 24) });
    const { impl, calls } = fakeFetch({ [TICK]: idle });
    expect(await tick({ ...env, CRON_MARKS: kv.store }, impl, AT)).toEqual({ skipped: true });
    expect(calls).toEqual([]);
    expect(kv.marks()).toEqual({ drafts: minutes(1).toISOString(), scheduled: minutes(60 * 24).toISOString() });
  });

  it("looks at the DB every 6 hours even without a mark, including the hour of the daily pruning", async () => {
    const kv = fakeKv();
    const { impl, calls } = fakeFetch({ [TICK]: idle });
    const called: string[] = [];
    // 00:05 から次の日の 00:00 までの、1日ぶんの 288 回
    for (let i = 0; i < 288; i++) {
      const before = calls.length;
      await tick({ ...env, CRON_MARKS: kv.store }, impl, minutes(i * 5));
      if (calls.length > before) called.push(minutes(i * 5).toISOString().slice(11, 16));
    }
    expect(called).toEqual(["06:00", "12:00", "18:00", "00:00"]);
    // 1日1回の間引き（DB を起こす）と同じ時刻に重ねて、起こす回数を増やさない
    const [minute, hour] = PRUNE_CRON.split(" ");
    expect(called).toContain(`${hour!.padStart(2, "0")}:${minute!.padStart(2, "0")}`);
  });

  it("calls the API when a mark is due, and rewrites the marks from what the API found in the DB", async () => {
    const kv = fakeKv({ drafts: minutes(-1), scheduled: minutes(60), build: minutes(-3) });
    const { impl, calls } = fakeFetch({
      [TICK]: { ...idle, next: { drafts: minutes(4).toISOString(), scheduled: minutes(60).toISOString(), build: null, workflow: null, autoPublish: null } },
    });
    expect((await tick({ ...env, CRON_MARKS: kv.store }, impl, AT)).skipped).toBe(false);
    expect(calls.map((c) => c.url)).toEqual([TICK]);
    // 残りのある下書きは次の時刻に、残りの無いビルド待ちは消える。変わらない予約の印には触らない
    expect(kv.marks()).toEqual({ drafts: minutes(4).toISOString(), scheduled: minutes(60).toISOString() });
    expect(kv.puts.filter((key) => key !== CRON_RECHECK_KEY)).toEqual([CRON_MARK_KEYS.drafts]);
    expect(kv.deletes.sort()).toEqual([CRON_MARK_KEYS.build, CRON_MARK_KEYS.drafts]);
  });

  it("looks at the DB once more on the run after it cleared a mark, then stops (a write that read the cleared mark from KV's cache is not lost)", async () => {
    const kv = fakeKv({ drafts: minutes(-1) });
    const withKv = { ...env, CRON_MARKS: kv.store };
    const { impl, calls } = fakeFetch({ [TICK]: idle });
    await tick(withKv, impl, AT);
    expect(kv.marks()).toEqual({});
    // 消した直後（KV の読み出しが古いあいだ）に API が下書きを保存しても、印は「まだある」と読めて書かれない。
    // その下書きは DB にあるので、次の回に印が無くても DB を見て拾う
    expect((await tick(withKv, impl, minutes(5))).skipped).toBe(false);
    // 見直しの回は何も消していないので、その次からは API を呼ばない
    expect(await tick(withKv, impl, minutes(10))).toEqual({ skipped: true });
    expect(await tick(withKv, impl, minutes(15))).toEqual({ skipped: true });
    expect(calls.map((c) => c.url)).toEqual([TICK, TICK]);
    expect(kv.data.size).toBe(0);
  });

  it("does not ask for another look after the periodic check, when it cleared nothing", async () => {
    const kv = fakeKv({ scheduled: minutes(600) });
    const { impl, calls } = fakeFetch({ [TICK]: { ...idle, next: { ...NO_NEXT, scheduled: minutes(600).toISOString() } } });
    await tick({ ...env, CRON_MARKS: kv.store }, impl, minutes(CHECK));
    expect(await tick({ ...env, CRON_MARKS: kv.store }, impl, minutes(CHECK + 5))).toEqual({ skipped: true });
    expect(calls).toHaveLength(1);
    expect(kv.puts).toEqual([]);
  });

  it("keeps the look-again mark when the API call fails", async () => {
    const kv = fakeKv();
    kv.data.set(CRON_RECHECK_KEY, JSON.stringify({ at: minutes(-5).toISOString() }));
    const failing = fakeFetch({}, [TICK]);
    await expect(tick({ ...env, CRON_MARKS: kv.store }, failing.impl, AT)).rejects.toThrow();
    expect(kv.data.has(CRON_RECHECK_KEY)).toBe(true);
  });

  it("clears the due marks before the API looks at the DB, so that a mark written meanwhile survives", async () => {
    const kv = fakeKv({ build: minutes(-1) });
    const seen: unknown[] = [];
    const impl = (async () => {
      seen.push(kv.marks());
      // API が DB を見たあとで、別のリクエスト（公開操作）がコミットして印を書いた
      await kv.store.put(CRON_MARK_KEYS.build, JSON.stringify({ at: minutes(0).toISOString() }));
      return new Response(JSON.stringify(idle), { status: 200 });
    }) as typeof fetch;
    await tick({ ...env, CRON_MARKS: kv.store }, impl, AT);
    expect(seen).toEqual([{}]);
    expect(kv.marks()).toEqual({ build: minutes(0).toISOString() });
  });

  it("moves a mark that is still in the future only when the next time is earlier", async () => {
    const run = async (nextScheduled: Date) => {
      const kv = fakeKv({ drafts: minutes(-1), scheduled: minutes(60) });
      const { impl } = fakeFetch({ [TICK]: { ...idle, next: { ...NO_NEXT, scheduled: nextScheduled.toISOString() } } });
      await tick({ ...env, CRON_MARKS: kv.store }, impl, AT);
      return kv.marks();
    };
    expect(await run(minutes(30))).toEqual({ scheduled: minutes(30).toISOString() });
    // 遅い時刻では上書きしない（そのあいだに API が書いた、もっと早い印を消さないため）。早すぎる印は、その時刻に DB を見て直る
    expect(await run(minutes(90))).toEqual({ scheduled: minutes(60).toISOString() });
  });

  it("puts the due marks back when the API call fails, and tries again on the next run", async () => {
    const kv = fakeKv({ scheduled: minutes(-2), drafts: minutes(30) });
    const failing = fakeFetch({}, [TICK]);
    await expect(tick({ ...env, CRON_MARKS: kv.store }, failing.impl, AT)).rejects.toThrow("/internal/tick failed: 500");
    expect(kv.marks()).toEqual({ scheduled: minutes(-2).toISOString(), drafts: minutes(30).toISOString() });

    const { impl, calls } = fakeFetch({ [TICK]: idle });
    expect((await tick({ ...env, CRON_MARKS: kv.store }, impl, minutes(5))).skipped).toBe(false);
    expect(calls.map((c) => c.url)).toEqual([TICK]);
    expect(kv.marks()).toEqual({ drafts: minutes(30).toISOString() });
  });

  it("tries again 5 minutes later when the periodic check fails, instead of waiting 6 hours", async () => {
    const kv = fakeKv({ scheduled: minutes(600) });
    const check = minutes(CHECK);
    const failing = fakeFetch({}, [TICK]);
    await expect(tick({ ...env, CRON_MARKS: kv.store }, failing.impl, check)).rejects.toThrow();
    expect(kv.marks()).toEqual({ drafts: check.toISOString(), build: check.toISOString(), workflow: check.toISOString(), autoPublish: check.toISOString(), scheduled: minutes(600).toISOString() });

    const { impl, calls } = fakeFetch({ [TICK]: idle });
    await tick({ ...env, CRON_MARKS: kv.store }, impl, minutes(CHECK + 5));
    expect(calls.map((c) => c.url)).toEqual([TICK]);
    expect(kv.marks()).toEqual({ scheduled: minutes(600).toISOString() });
  });

  it("keeps the build mark while the build is debouncing", async () => {
    const kv = fakeKv({ build: minutes(-1) });
    const { impl, calls } = fakeFetch({
      [TICK]: { ...idle, build: { trigger: false, reason: "debouncing" }, next: { ...NO_NEXT, build: AT.toISOString() } },
    });
    await tick({ ...env, CRON_MARKS: kv.store }, impl, AT);
    expect(kv.marks()).toEqual({ build: AT.toISOString() });
    await tick({ ...env, CRON_MARKS: kv.store }, impl, minutes(5));
    expect(calls.map((c) => c.url)).toEqual([TICK, TICK]);
  });

  it("keeps the build mark when the deploy hook fails, so that the next run asks for the same build again (without a new publish event)", async () => {
    const kv = fakeKv({ build: minutes(-1) });
    const withKv = { ...env, CRON_MARKS: kv.store };
    const build = (attempts: number) => ({
      [TICK]: { ...idle, build: { trigger: true, buildId: "b", contentHash: "h", attempts }, next: { ...NO_NEXT, build: AT.toISOString() } },
    });

    const first = fakeFetch(build(1), [HOOK]);
    await expect(tick(withKv, first.impl, AT)).rejects.toThrow("deploy hook failed: 500");
    expect(kv.marks()).toEqual({ build: AT.toISOString() });

    // 次の回（6時間に1回の確認の回ではない）も、印が残っているので API を呼ぶ。API は同じビルドを返す
    const second = fakeFetch(build(2), [HOOK]);
    await expect(tick(withKv, second.impl, minutes(5))).rejects.toThrow("deploy hook failed: 500");
    expect(second.calls.map((c) => c.url)).toEqual([TICK, HOOK]);
    expect(kv.marks()).toEqual({ build: AT.toISOString() });

    // フックを呼べた回。印はまだ消さない
    const third = fakeFetch(build(3));
    expect(ran(await tick(withKv, third.impl, minutes(10))).deployed).toBe(true);
    expect(third.calls.map((c) => c.url)).toEqual([TICK, HOOK, "https://api.test/internal/builds/b/triggered"]);
    expect(kv.marks()).toEqual({ build: AT.toISOString() });

    // 次の回に API が「変更なし」と答えて、印が消える。印を消したので、もう1回だけ DB を見て、そのあとは API を呼ばない
    const fourth = fakeFetch({ [TICK]: idle });
    await tick(withKv, fourth.impl, minutes(15));
    expect(fourth.calls.map((c) => c.url)).toEqual([TICK]);
    expect(kv.marks()).toEqual({});
    await tick(withKv, fourth.impl, minutes(20));
    expect(await tick(withKv, fourth.impl, minutes(25))).toEqual({ skipped: true });
    expect(fourth.calls).toHaveLength(2);
  });

  it("keeps the build mark when the hook was called but the API could not be told", async () => {
    const kv = fakeKv({ build: minutes(-1) });
    const { impl } = fakeFetch(
      { [TICK]: { ...idle, build: { trigger: true, buildId: "b", contentHash: "h", attempts: 1 }, next: { ...NO_NEXT, build: AT.toISOString() } } },
      ["https://api.test/internal/builds/b/triggered"],
    );
    await expect(tick({ ...env, CRON_MARKS: kv.store }, impl, AT)).rejects.toThrow("/internal/builds/b/triggered failed: 500");
    expect(kv.marks()).toEqual({ build: AT.toISOString() });
  });

  it("calls the API as before when KV cannot be read, and when a mark is unreadable", async () => {
    const broken: CronMarkStore = {
      get: async () => {
        throw new Error("kv down");
      },
      put: async () => {
        throw new Error("kv down");
      },
      delete: async () => {
        throw new Error("kv down");
      },
    };
    const down = fakeFetch({ [TICK]: idle });
    expect((await tick({ ...env, CRON_MARKS: broken }, down.impl, AT)).skipped).toBe(false);

    const kv = fakeKv();
    kv.data.set(CRON_MARK_KEYS.drafts, "not json");
    const { impl, calls } = fakeFetch({ [TICK]: idle });
    expect((await tick({ ...env, CRON_MARKS: kv.store }, impl, AT)).skipped).toBe(false);
    expect(calls.map((c) => c.url)).toEqual([TICK]);
    expect(kv.marks()).toEqual({});
  });

  it("does not stop the run when a mark cannot be written", async () => {
    const kv = fakeKv({ drafts: minutes(-1) });
    const store: CronMarkStore = {
      ...kv.store,
      put: async () => {
        throw new Error("kv down");
      },
    };
    const { impl } = fakeFetch({ [TICK]: { ...idle, next: { ...NO_NEXT, drafts: minutes(5).toISOString() } } });
    expect((await tick({ ...env, CRON_MARKS: store }, impl, AT)).skipped).toBe(false);
  });
});

describe("an answer of /internal/tick in another shape", () => {
  const quiet = () => vi.spyOn(console, "error").mockImplementation(() => undefined);

  it("counts as a failed call: the due marks come back, and nothing is triggered", async () => {
    const { run: _r, ...noRun } = idle;
    const { build: _b, ...noBuild } = idle;
    const { next: _n, ...noNext } = idle;
    const broken: unknown[] = [
      [],
      noRun,
      noBuild,
      noNext,
      { ...idle, next: "2099-01-01" },
      { ...idle, run: { done: [], retrying: [], failed: [{ id: 1 }] } },
      { ...idle, build: { trigger: true } },
      { ...idle, build: { trigger: "true", buildId: "b", contentHash: "h", attempts: 1 } },
    ];
    for (const body of broken) {
      const kv = fakeKv({ build: minutes(-1), drafts: minutes(30) });
      const { impl, calls } = fakeFetch({ [TICK]: body });
      await expect(tick({ ...env, CRON_MARKS: kv.store }, impl, AT)).rejects.toThrow("/internal/tick returned an unexpected response");
      expect(calls.map((c) => c.url)).toEqual([TICK]);
      expect(kv.marks()).toEqual({ build: minutes(-1).toISOString(), drafts: minutes(30).toISOString() });
    }
  });

  it("still deploys when only the drafts or the workflow part is odd (they are for the log and the notice)", async () => {
    const log = quiet();
    const { impl } = fakeFetch({
      [TICK]: { ...idle, drafts: { promoted: 1 }, workflow: { failed: [{}] }, build: { trigger: true, buildId: "b", contentHash: "h", attempts: 1 } },
    });
    const r = ran(await tick(env, impl));
    expect(r).toMatchObject({ drafts: null, workflow: null, deployed: true });
    expect(log).toHaveBeenCalledTimes(2);
    log.mockRestore();
  });

  it("treats a next time that is not a string as no work left, as with an older API", async () => {
    const kv = fakeKv({ build: minutes(-1) });
    const { impl } = fakeFetch({ [TICK]: { ...idle, next: { ...NO_NEXT, build: 1, scheduled: { at: "x" } } } });
    await tick({ ...env, CRON_MARKS: kv.store }, impl, AT);
    expect(kv.marks()).toEqual({});
  });

  it("looks at the DB when a mark is JSON of another shape", async () => {
    for (const value of ["null", "[]", "{}", '{"at":5}', '{"at":"soon"}']) {
      const kv = fakeKv();
      kv.data.set(CRON_MARK_KEYS.scheduled, value);
      const { impl, calls } = fakeFetch({ [TICK]: idle });
      await tick({ ...env, CRON_MARKS: kv.store }, impl, AT);
      expect(calls.map((c) => c.url), value).toEqual([TICK]);
    }
  });
});
