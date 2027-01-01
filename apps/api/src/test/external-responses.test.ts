import { generateKeyPairSync } from "node:crypto";
import { exportJWK, generateKeyPair } from "jose";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createGoogleReporting, GoogleApiError, googleFailure } from "../analytics/google";
import { whisperTranscriber } from "../audio/transcribe";
import { createGoogleOidc } from "../auth/google";
import { parseServiceAccount } from "../config";
import { CostApiError, createNeonSource } from "../costs/neon";
import { parseCronMark } from "../cron/marks";
import { createGoogleDataClient, GoogleDataError } from "../googleData/client";
import { BLUESKY_SCOPE, BlueskyApiError, createBlueskyClient, generateDpopKey, parseBlueskyClientKey } from "../sns/bluesky-client";
import { createXClient, XApiError } from "../sns/x-client";
import { fireRoutine } from "../workflows/routine";

/**
 * 外のサービスが 200 で、知らない形の本文を返したときの動き。DB は使わない。
 * 形の決まった失敗（理由つき）になり、`null.rows` のような素のエラーにも、「数字が 0」という取り違えにもならないことを確かめる。
 */

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
/** JSON だが、どの応答としても知らない形のもの */
const ODD: unknown[] = [null, [], "x", 1];
const caught = (p: Promise<unknown>): Promise<unknown> =>
  p.then(
    (v) => {
      throw new Error(`expected a failure, got ${JSON.stringify(v)}`);
    },
    (e: unknown) => e,
  );
/**
 * 同時に始めた処理の失敗を、まとめて受け取る。始めた順に1つずつ待つと、あとの処理が、待ち始める前に失敗したときに
 * 「受け取り手の無い失敗」（unhandled rejection）になり、テストが全部通っていても vitest が落ちる
 */
const allCaught = (ps: Promise<unknown>[]): Promise<unknown[]> => Promise.all(ps.map(caught));

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Google Analytics・Search Console（サービスアカウント）", () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048, publicKeyEncoding: { type: "spki", format: "pem" }, privateKeyEncoding: { type: "pkcs8", format: "pem" } });
  const reporting = (answer: () => Response, token: unknown = { access_token: "t", expires_in: 3599 }) =>
    createGoogleReporting({
      account: { clientEmail: "a@example.com", privateKey },
      fetch: (async (input: RequestInfo | URL) => (String(input) === "https://oauth2.googleapis.com/token" ? json(token) : answer())) as typeof fetch,
    });
  const REQUEST = [{ dateRanges: [{ startDate: "yesterday", endDate: "yesterday" }], metrics: [{ name: "activeUsers" }] }];

  it("数字が1つも無い応答（rows ごと無い）は、今までどおり空で返す", async () => {
    expect(await reporting(() => json({})).searchAnalytics("https://a.test/", { startDate: "a", endDate: "b" })).toEqual([]);
    expect(await reporting(() => json({})).listSitemaps("https://a.test/")).toEqual([]);
    expect(await reporting(() => json({ reports: [{ metadata: null }] })).runReports("1", REQUEST)).toEqual([{}]);
  });

  it("知らない形の応答は、空の数字と取り違えずに失敗にする", async () => {
    for (const make of [...ODD.map((b) => () => json(b)), () => new Response("<html>", { status: 200 }), () => json({ rows: {}, sitemap: {}, reports: {} }), () => json({ rows: [1], sitemap: [1], reports: [1] })]) {
      const r = reporting(make);
      for (const err of await allCaught([r.searchAnalytics("https://a.test/", { startDate: "a", endDate: "b" }), r.listSitemaps("https://a.test/"), r.runReports("1", REQUEST)])) {
        expect(err).toBeInstanceOf(GoogleApiError);
        expect(err).toMatchObject({ reason: "unknown" });
      }
    }
  });

  it("数字の型が変わったら、0 と読み替えずに失敗にする", async () => {
    const err = await caught(reporting(() => json({ rows: [{ clicks: "12" }] })).searchAnalytics("https://a.test/", { startDate: "a", endDate: "b" }));
    expect(err).toMatchObject({ reason: "unknown" });
  });

  it("トークンの応答が知らない形なら、認証の失敗にする", async () => {
    for (const token of [...ODD, { access_token: 1 }]) expect(await caught(reporting(() => json({}), token).listSitemaps("https://a.test/"))).toMatchObject({ reason: "auth" });
  });

  it("エラーの本文が知らない形でも、ステータスから理由を決める", () => {
    for (const body of [...ODD, { error: 1 }, { error: [] }, { error: { details: [null, 1], errors: "x" } }]) expect(googleFailure(403, body)).toBe("permission_denied");
    expect(googleFailure(400, { error: { errors: [null, { reason: "quotaExceeded" }] } })).toBe("quota");
  });
});

describe("Google 連携（OAuth）", () => {
  const client = (answer: () => Response) => createGoogleDataClient({ clientId: "c", clientSecret: "s", redirectUri: "r", fetch: (async () => answer()) as typeof fetch });
  const GSC = { startDate: "a", endDate: "b", dimensions: [], rowLimit: 1, type: "web" as const };
  const GA = { dateRanges: [], metrics: [] };

  it("数字が1つも無い応答は、今までどおり空で返す", async () => {
    const c = client(() => json({}));
    expect(await c.searchAnalytics("t", "s", GSC)).toEqual([]);
    expect(await c.listSearchConsoleSites("t")).toEqual([]);
    expect(await c.listGaProperties("t")).toEqual([]);
    expect(await c.runReport("t", "1", GA)).toEqual({});
  });

  it("知らない形の応答は、空の数字と取り違えずに失敗にする", async () => {
    const odd = { rows: [{ keys: "x", dimensionValues: {} }], siteEntry: {}, accountSummaries: [{ propertySummaries: "x" }] };
    for (const make of [...ODD.map((b) => () => json(b)), () => new Response("<html>", { status: 200 }), () => json(odd)]) {
      const c = client(make);
      for (const err of await allCaught([c.searchAnalytics("t", "s", GSC), c.listSearchConsoleSites("t"), c.listGaProperties("t"), c.runReport("t", "1", GA)])) {
        expect(err).toBeInstanceOf(GoogleDataError);
        expect(err).toMatchObject({ reason: "unknown" });
      }
    }
  });

  it("引き換えの応答が知らない形なら、更新用のトークンもスコープも無いものとして返す（呼ぶ側が接続を断る）", async () => {
    for (const body of [...ODD, { refresh_token: 1, scope: [], id_token: "a.b.c" }, { id_token: `x.${Buffer.from("null").toString("base64url")}.y` }]) {
      expect(await client(() => json(body)).exchangeCode({ code: "c", codeVerifier: "v" })).toEqual({ refreshToken: null, scopes: [], email: null });
      expect(await caught(client(() => json(body)).refreshAccessToken("r"))).toMatchObject({ reason: "token_expired" });
    }
  });
});

describe("Google ログイン", () => {
  it("ID トークンが文字列で返らなければ、検証へ進まずに断る", async () => {
    const oidc = createGoogleOidc({ clientId: "c", clientSecret: "s", redirectUri: "r" });
    for (const body of [...ODD, {}, { id_token: 1 }, { id_token: "" }]) {
      vi.stubGlobal("fetch", async () => json(body));
      expect(String(await caught(oidc.exchangeCode({ code: "c", nonce: "n" })))).toContain("no id_token");
    }
  });
});

describe("Neon の消費量 API", () => {
  const usage = (body: unknown) =>
    createNeonSource({ apiKey: "k", orgId: "o", metrics: ["compute_unit_seconds"], fetch: (async () => json(body)) as unknown as typeof fetch }).fetchMonthlyUsage(new Date(), new Date());
  const withMetrics = (metrics: unknown, timeframe_start: unknown = "2026-10-01T00:00:00Z") => ({ projects: [{ periods: [{ consumption: [{ timeframe_start, metrics }] }] }] });

  it("プロジェクトが無ければ空、知らない指標や数字でない指標は読み飛ばす", async () => {
    expect(await usage({ projects: [] })).toEqual({});
    expect(await usage({ projects: null })).toEqual({});
    expect(await usage({ projects: [{ periods: null }] })).toEqual({});
    expect(await usage(withMetrics([{ metric_name: "compute_unit_seconds", value: 3 }, { metric_name: "compute_unit_seconds", value: null }, { metric_name: 1 }, {}]))).toEqual({
      "2026-10": { compute_unit_seconds: 3 },
    });
  });

  it("知らない形の応答は、使用量 0 として控えずに失敗にする", async () => {
    for (const body of [...ODD, {}, { data: [] }, { projects: {} }, { projects: [1] }, withMetrics("x"), withMetrics([], 5)]) {
      const err = await caught(usage(body));
      expect(err).toBeInstanceOf(CostApiError);
      expect(err).toMatchObject({ reason: "unknown", status: 200 });
    }
  });
});

describe("X", () => {
  const client = (answer: () => Response) => createXClient({ clientId: "c", clientSecret: "s", redirectUri: "r", fetchImpl: (async () => answer()) as typeof fetch });

  it("200 の本文が知らない形なら、X の失敗として返す", async () => {
    for (const body of [...ODD, {}, { data: null }, { data: [] }, { data: { id: 1 } }]) {
      const c = client(() => json(body));
      for (const err of await allCaught([c.exchangeCode({ code: "c", codeVerifier: "v" }), c.me("t"), c.createPost("t", "x")])) {
        expect(err).toBeInstanceOf(XApiError);
        expect(err).toMatchObject({ kind: "unavailable", status: 200 });
      }
    }
    expect(await caught(client(() => new Response("<html>", { status: 200 })).refresh("r"))).toMatchObject({ kind: "unavailable" });
  });

  it("失敗の本文が知らない形でも、種類はステータスから決まる", async () => {
    for (const body of [...ODD, { detail: 1 }]) expect(await caught(client(() => json(body, 403)).me("t"))).toMatchObject({ kind: "forbidden", detail: null });
  });
});

describe("Bluesky", () => {
  const AS = "https://auth.example.com";
  const META = { issuer: AS, pushed_authorization_request_endpoint: `${AS}/par`, authorization_endpoint: `${AS}/authorize`, token_endpoint: `${AS}/token` };
  const client = (answer: () => Response) =>
    createBlueskyClient({
      clientId: "c",
      redirectUri: "r",
      clientKey: null,
      clientUri: "u",
      fetchImpl: (async (input: RequestInfo | URL) => (String(input).includes("/.well-known/") ? json(META) : answer())) as typeof fetch,
    });

  it("200 の本文が知らない形なら、Bluesky の失敗として返す", async () => {
    const dpopKey = await generateDpopKey();
    const partial = [{}, { request_uri: 1, uri: 1 }, { access_token: "a", sub: 1, token_type: "DPoP", scope: BLUESKY_SCOPE }];
    for (const body of [...ODD, ...partial]) {
      const c = client(() => json(body));
      for (const err of await allCaught([
        c.authorize({ issuer: AS, loginHint: "h", state: "s", codeChallenge: "c", dpopKey }),
        c.exchangeCode({ issuer: AS, code: "c", codeVerifier: "v", dpopKey }),
        c.createPost({ pdsUrl: AS, accessToken: "t", dpopKey, did: "did:plc:x", text: "x" }),
      ])) {
        expect(err).toBeInstanceOf(BlueskyApiError);
        expect(err).toMatchObject({ kind: "unavailable", status: 200 });
      }
    }
  });

  it("DPoP の鍵が読めなければ、送らずに、連携し直しを求める失敗にする", async () => {
    const send = vi.fn(() => json({ uri: "at://x" }));
    for (const dpopKey of ["", "x", "null", "[]", "{}", '{"kty":"EC","crv":"P-256","x":"a","y":"b"}']) {
      expect(await caught(client(send).createPost({ pdsUrl: AS, accessToken: "t", dpopKey, did: "did:plc:x", text: "x" }))).toMatchObject({ kind: "unauthorized" });
    }
    expect(send).not.toHaveBeenCalled();
  });

  it("つないだときに作る鍵は、そのまま読める", async () => {
    const { privateKey } = await generateKeyPair("ES256", { extractable: true });
    for (const key of [await generateDpopKey(), JSON.stringify(await exportJWK(privateKey))]) expect(parseBlueskyClientKey(key)).toMatchObject({ kty: "EC", crv: "P-256" });
    for (const odd of ["null", "[]", '"x"', "{}"]) expect(parseBlueskyClientKey(odd)).toBeNull();
  });
});

describe("そのほか", () => {
  it("Routine の応答が知らない形なら、bad_response にする", async () => {
    const url = "https://api.anthropic.com/v1/claude_code/routines/trig_01AbCdEf/fire";
    for (const body of [...ODD, {}, { claude_code_session_id: "s", claude_code_session_url: "http://x" }]) {
      expect(await fireRoutine({ url, token: "t" }, (async () => json(body)) as typeof fetch)).toMatchObject({ ok: false, reason: "bad_response" });
    }
  });

  it("書き起こしの応答が知らない形なら、空の文字を返す", async () => {
    for (const out of [...ODD, {}, { text: 1 }]) expect(await whisperTranscriber({ run: async () => out })(new Uint8Array(1))).toBe("");
  });

  it("サービスアカウントの鍵と、Cron の印は、JSON でも形が違えば使わない", () => {
    for (const odd of ["null", "[]", '"x"', "{}", '{"client_email":1,"private_key":1}']) expect(parseServiceAccount(odd)).toBe("invalid");
    for (const odd of [null, "", "x", "null", "[]", "{}", '{"at":5}', '{"at":"soon"}']) expect(parseCronMark(odd)).toBeNull();
    expect(parseCronMark('{"at":"2026-10-01T00:00:00.000Z"}')).toBe(Date.UTC(2026, 9, 1));
  });
});
