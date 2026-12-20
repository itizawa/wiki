import { auditSentenceText, type AuditLogEntry, type SnsStatus } from "@wiki/shared";
import { calculateJwkThumbprint, EmbeddedJWK, exportJWK, generateKeyPair, importJWK, jwtVerify, type JWK } from "jose";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BLUESKY_OAUTH_COOKIE, issueSession, SESSION_COOKIE } from "../auth/session";
import { loadConfig, type AppConfig } from "../config";
import { decryptToken } from "../crypto/token";
import { wikiSnsAccounts } from "../db/schema";
import { BLUESKY_SCOPE, linkFacets, publicHttpsOrigin } from "../sns/bluesky-client";
import { codeChallengeOf } from "../sns/x-client";
import { setup, testConfig, W } from "./harness";

let ctx: Awaited<ReturnType<typeof setup>>;
afterEach(async () => {
  await ctx?.close();
  ctx = undefined as unknown as typeof ctx;
});

const TOKEN_KEY = "sns-token-key-sns-token-key-sns-token-key";
const SNS_TAB = "http://admin.test/w/wiki/settings/sns";
const DID = "did:plc:ewvi7nxzyoun6zhxrhs64oiz";
const HANDLE = "wiki.example.com";
const PDS = "https://pds.example.com";
const AS = "https://auth.example.com";

const { privateKey: clientPrivate } = await generateKeyPair("ES256", { extractable: true });
const CLIENT_KEY = (await exportJWK(clientPrivate)) as JWK;
const BLUESKY_CONFIG: NonNullable<AppConfig["bluesky"]> = {
  clientId: "http://admin.test/api/auth/bluesky/client-metadata.json",
  redirectUri: "http://admin.test/api/auth/bluesky/callback",
  clientKey: CLIENT_KEY,
  clientUri: "http://admin.test",
  tokenKey: TOKEN_KEY,
};

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

type Call = { url: string; method: string; body: Record<string, any> | null; authorization: string | null; dpop: { jwk: JWK; payload: Record<string, unknown> } | null };

/**
 * Bluesky の側（AppView・PLC・PDS・認可サーバー）の代わり。`fetch` として渡す。
 * DPoP の証明を確かめ、最初の要求には nonce を求める（認可サーバーは 400 の `use_dpop_nonce`、PDS は 401 の `WWW-Authenticate`）。
 * トークンは、もらうたびに番号が進む（更新用のトークンが置き換わるのを確かめる）。
 */
function fakeBluesky() {
  const calls: Call[] = [];
  let issued = 0;
  const nonce = { as: "as-nonce-1", pds: "pds-nonce-1" };
  const bs = {
    calls,
    didDoc: (): Response =>
      json({
        id: DID,
        alsoKnownAs: [`at://${HANDLE}`],
        service: [{ id: "#atproto_pds", type: "AtprotoPersonalDataServer", serviceEndpoint: PDS }],
      }),
    resolveHandle: (handle: string): Response => (handle === HANDLE ? json({ did: DID }) : json({ error: "InvalidRequest", message: "Unable to resolve handle" }, 400)),
    token: (_body: Record<string, string>): Response => {
      issued += 1;
      return json({ access_token: `access-${issued}`, token_type: "DPoP", refresh_token: `refresh-${issued}`, expires_in: 1800, scope: BLUESKY_SCOPE, sub: DID });
    },
    post: (): Response => json({ uri: `at://${DID}/app.bsky.feed.post/3kabcdefg2k2a`, cid: "bafyrei" }),
    revoke: (): Response => new Response(null, { status: 200 }),
  };
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    const body = init?.body instanceof URLSearchParams ? Object.fromEntries(init.body) : typeof init?.body === "string" ? JSON.parse(init.body) : null;
    const proof = headers.get("dpop");
    let dpop: Call["dpop"] = null;
    if (proof) {
      const verified = await jwtVerify(proof, EmbeddedJWK, { typ: "dpop+jwt", algorithms: ["ES256"] });
      dpop = { jwk: verified.protectedHeader.jwk as JWK, payload: verified.payload as Record<string, unknown> };
    }
    calls.push({ url, method: init?.method ?? "GET", body, authorization: headers.get("authorization"), dpop });
    const { origin, pathname, searchParams } = new URL(url);

    if (url.startsWith("https://public.api.bsky.app/xrpc/com.atproto.identity.resolveHandle")) return bs.resolveHandle(searchParams.get("handle")!);
    if (url.startsWith("https://public.api.bsky.app/xrpc/app.bsky.actor.getProfile")) return json({ did: DID, handle: HANDLE, displayName: "わたしの wiki" });
    if (url === `https://plc.directory/${DID}`) return bs.didDoc();
    if (url === `${PDS}/.well-known/oauth-protected-resource`) return json({ resource: PDS, authorization_servers: [AS] });
    if (url === `${AS}/.well-known/oauth-authorization-server`) {
      return json({
        issuer: AS,
        pushed_authorization_request_endpoint: `${AS}/oauth/par`,
        authorization_endpoint: `${AS}/oauth/authorize`,
        token_endpoint: `${AS}/oauth/token`,
        revocation_endpoint: `${AS}/oauth/revoke`,
      });
    }
    if (origin === AS && dpop?.payload.nonce !== nonce.as) return json({ error: "use_dpop_nonce" }, 400, { "dpop-nonce": nonce.as });
    if (url === `${AS}/oauth/par`) return json({ request_uri: "urn:ietf:params:oauth:request_uri:req-1", expires_in: 299 }, 201);
    if (url === `${AS}/oauth/token`) return bs.token(body);
    if (url === `${AS}/oauth/revoke`) return bs.revoke();
    if (url === `${PDS}/xrpc/com.atproto.repo.createRecord`) {
      if (dpop?.payload.nonce !== nonce.pds) return json({ error: "use_dpop_nonce" }, 401, { "dpop-nonce": nonce.pds, "www-authenticate": 'DPoP error="use_dpop_nonce"' });
      return bs.post();
    }
    return json({ error: "NotFound" }, 404);
  }) as typeof fetch;
  return { bs, fetchImpl, count: (part: string) => calls.filter((c) => c.url.endsWith(part)).length, last: (part: string) => calls.filter((c) => c.url.endsWith(part)).at(-1)! };
}

async function setupWithBluesky(config: Partial<AppConfig> = {}) {
  const fake = fakeBluesky();
  ctx = await setup({ blueskyFetch: fake.fetchImpl, config: { bluesky: BLUESKY_CONFIG, ...config } });
  return fake;
}

/** 認可を始め、Bluesky の画面から戻ってきたところまでを通す。query は認可サーバーが付けるもの（既定は、始めたときの state と code と iss）。 */
async function roundTrip(opts: { userId?: string; handle?: string; query?: (state: string) => string } = {}) {
  const userId = opts.userId ?? ctx.owner.id;
  const start = await (await ctx.callAs(userId))("POST", `${W}/sns/bluesky/connect`, { handle: opts.handle ?? `@${HANDLE}` });
  expect(start.status, JSON.stringify(start.body)).toBe(200);
  const url = new URL(start.body.url);
  const oauthCookie = /wiki_bluesky_oauth=([^;]+)/.exec(start.headers.get("set-cookie") ?? "")![1]!;
  const session = `${SESSION_COOKIE}=${await issueSession(ctx.db, ctx.config.sessionSecret, userId)}`;
  const state = new URLSearchParams(atobState(oauthCookie)).get("state")!;
  const query = opts.query ? opts.query(state) : `state=${state}&iss=${encodeURIComponent(AS)}&code=the-code`;
  const res = await ctx.app.request(`/auth/bluesky/callback?${query}`, { headers: { cookie: `${session}; ${BLUESKY_OAUTH_COOKIE}=${oauthCookie}` } });
  return { url, res, location: res.headers.get("location"), state };
}

/** Cookie（署名付きの JWT）から state を取り出す（認可の画面の URL には state が載らないため）。 */
function atobState(cookie: string): string {
  const payload = JSON.parse(Buffer.from(cookie.split(".")[1]!, "base64url").toString()) as { state: string };
  return `state=${payload.state}`;
}

async function account() {
  const [row] = await ctx.db.select().from(wikiSnsAccounts);
  return row;
}

async function snsAudit(): Promise<string[]> {
  const res = await ctx.call("GET", `${W}/audit-logs`);
  return (res.body.entries as AuditLogEntry[]).filter((e) => e.action.startsWith("sns_")).map(auditSentenceText);
}

describe("sns: bluesky config", () => {
  it("uses a loopback client on localhost and a confidential client with a key on https", async () => {
    const base = { SESSION_SECRET: testConfig.sessionSecret, SNS_TOKEN_KEY: TOKEN_KEY };
    const local = loadConfig({ ...base, ADMIN_ORIGIN: "http://localhost:5178" }).bluesky!;
    expect(local.redirectUri).toBe("http://127.0.0.1:5178/api/auth/bluesky/loopback-callback");
    expect(local.clientKey).toBeNull();
    const clientId = new URL(local.clientId);
    expect(`${clientId.protocol}//${clientId.host}${clientId.pathname}`).toBe("http://localhost/");
    expect(local.clientId.startsWith("http://localhost?")).toBe(true);
    expect(clientId.searchParams.get("redirect_uri")).toBe(local.redirectUri);
    expect(clientId.searchParams.get("scope")).toBe(BLUESKY_SCOPE);

    const https = { ...base, ADMIN_ORIGIN: "https://admin.example.com" };
    expect(loadConfig(https).bluesky).toBeNull();
    expect(loadConfig({ ...https, BLUESKY_CLIENT_KEY: "not json" }).bluesky).toBeNull();
    expect(loadConfig({ ...https, BLUESKY_CLIENT_KEY: JSON.stringify({ kty: "EC", crv: "P-256", x: "a", y: "b" }) }).bluesky).toBeNull();
    expect(loadConfig({ ...https, BLUESKY_CLIENT_KEY: JSON.stringify(CLIENT_KEY) }).bluesky).toMatchObject({
      clientId: "https://admin.example.com/api/auth/bluesky/client-metadata.json",
      redirectUri: "https://admin.example.com/api/auth/bluesky/callback",
      clientKey: { kty: "EC", crv: "P-256", d: CLIENT_KEY.d },
    });
    expect(loadConfig({ ...https, SNS_TOKEN_KEY: "short", BLUESKY_CLIENT_KEY: JSON.stringify(CLIENT_KEY) }).bluesky).toBeNull();
  });

  it("is unavailable until configured", async () => {
    ctx = await setup();
    expect((await ctx.call<SnsStatus>("GET", `${W}/sns`)).body.bluesky).toEqual({ available: false, account: null });
    expect((await ctx.call("POST", `${W}/sns/bluesky/connect`, { handle: HANDLE })).body.error.code).toBe("bluesky_not_configured");
    expect((await ctx.app.request("/auth/bluesky/client-metadata.json")).status).toBe(404);
  });

  it("serves the client metadata with the public key only", async () => {
    await setupWithBluesky();
    const res = await ctx.app.request("/auth/bluesky/client-metadata.json");
    expect(res.status).toBe(200);
    const meta = (await res.json()) as Record<string, any>;
    expect(meta).toMatchObject({
      client_id: BLUESKY_CONFIG.clientId,
      redirect_uris: [BLUESKY_CONFIG.redirectUri],
      scope: BLUESKY_SCOPE,
      dpop_bound_access_tokens: true,
      token_endpoint_auth_method: "private_key_jwt",
      grant_types: ["authorization_code", "refresh_token"],
    });
    expect(meta.jwks.keys).toHaveLength(1);
    expect(meta.jwks.keys[0]).toMatchObject({ kty: "EC", crv: "P-256", x: CLIENT_KEY.x, y: CLIENT_KEY.y, alg: "ES256" });
    expect(meta.jwks.keys[0].d).toBeUndefined();
    // loopback client の戻り先は、本番（confidential client）では使わない
    expect((await ctx.app.request("/auth/bluesky/loopback-callback?state=a")).status).toBe(404);
  });

  it("moves a loopback callback back to the admin origin, keeping the query", async () => {
    ctx = await setup({ config: { bluesky: { ...BLUESKY_CONFIG, clientKey: null } } });
    const res = await ctx.app.request("/auth/bluesky/loopback-callback?state=s&iss=https%3A%2F%2Fauth.example.com&code=c");
    expect(res.headers.get("location")).toBe("http://admin.test/api/auth/bluesky/callback?state=s&iss=https%3A%2F%2Fauth.example.com&code=c");
  });
});

describe("sns: bluesky", () => {
  it("connects an account through atproto OAuth (PAR, PKCE, DPoP), keeping the tokens and the DPoP key encrypted", async () => {
    const fake = await setupWithBluesky();
    const { url, location } = await roundTrip();

    expect(`${url.origin}${url.pathname}`).toBe(`${AS}/oauth/authorize`);
    expect(Object.fromEntries(url.searchParams)).toEqual({ client_id: BLUESKY_CONFIG.clientId, request_uri: "urn:ietf:params:oauth:request_uri:req-1" });
    expect(location).toBe(`${SNS_TAB}?bluesky=connected`);

    // 認可の要求（PAR）：nonce を求められたら1回だけ送り直す。client は秘密鍵で署名した JWT で名乗る
    expect(fake.count("/oauth/par")).toBe(2);
    const par = fake.last("/oauth/par");
    expect(par.body).toMatchObject({
      response_type: "code",
      client_id: BLUESKY_CONFIG.clientId,
      redirect_uri: BLUESKY_CONFIG.redirectUri,
      scope: BLUESKY_SCOPE,
      login_hint: HANDLE,
      code_challenge_method: "S256",
      client_assertion_type: "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
    });
    const assertion = await jwtVerify(par.body!.client_assertion, await importJWK({ ...CLIENT_KEY, d: undefined }, "ES256"), {
      issuer: BLUESKY_CONFIG.clientId,
      subject: BLUESKY_CONFIG.clientId,
      audience: AS,
    });
    expect(assertion.protectedHeader.kid).toBe(await calculateJwkThumbprint({ kty: "EC", crv: "P-256", x: CLIENT_KEY.x, y: CLIENT_KEY.y }));
    expect(par.dpop!.payload).toMatchObject({ htm: "POST", htu: `${AS}/oauth/par`, nonce: "as-nonce-1" });

    // コードの交換：始めたときと同じ DPoP の鍵と PKCE の値で行う
    const exchange = fake.last("/oauth/token");
    expect(exchange.body).toMatchObject({ grant_type: "authorization_code", code: "the-code", redirect_uri: BLUESKY_CONFIG.redirectUri });
    expect(await codeChallengeOf(exchange.body!.code_verifier)).toBe(par.body!.code_challenge);
    expect(exchange.dpop!.jwk).toEqual(par.dpop!.jwk);
    expect(exchange.dpop!.jwk.d).toBeUndefined();

    const status = await ctx.call<SnsStatus>("GET", `${W}/sns`);
    expect(status.body.bluesky).toMatchObject({ available: true, account: { username: HANDLE, displayName: "わたしの wiki", connectedBy: "オーナー" } });
    expect(status.body.x.account).toBeNull();
    expect(JSON.stringify(status.body)).not.toContain("access-1");

    const row = (await account())!;
    expect(row).toMatchObject({ provider: "bluesky", externalId: DID, username: HANDLE, serviceUrl: PDS, authServer: AS, scopes: BLUESKY_SCOPE });
    const context = `${row.wikiId}:bluesky`;
    expect(row.accessTokenEnc).not.toContain("access-1");
    expect(await decryptToken(TOKEN_KEY, row.accessTokenEnc, context)).toBe("access-1");
    expect(await decryptToken(TOKEN_KEY, row.refreshTokenEnc!, context)).toBe("refresh-1");
    const dpopKey = JSON.parse((await decryptToken(TOKEN_KEY, row.dpopKeyEnc!, context))!) as JWK;
    expect({ kty: dpopKey.kty, crv: dpopKey.crv, x: dpopKey.x, y: dpopKey.y }).toEqual(exchange.dpop!.jwk);
    expect(row.dpopKeyEnc).not.toContain(dpopKey.d!);
    expect(await snsAudit()).toEqual([`Bluesky のアカウント（@${HANDLE}）を連携しました`]);
  });

  it("does not keep the DPoP private key readable in the cookie", async () => {
    await setupWithBluesky();
    const start = await ctx.call("POST", `${W}/sns/bluesky/connect`, { handle: HANDLE });
    const cookie = /wiki_bluesky_oauth=([^;]+)/.exec(start.headers.get("set-cookie")!)![1]!;
    const payload = Buffer.from(cookie.split(".")[1]!, "base64url").toString();
    expect(payload).not.toMatch(/"d":/);
    expect(payload).toContain('"dk":"v1.');
  });

  it("tells when the handle cannot be found, before going to bluesky", async () => {
    const fake = await setupWithBluesky();
    const missing = await ctx.call("POST", `${W}/sns/bluesky/connect`, { handle: "nobody.example.com" });
    expect(missing.status).toBe(422);
    expect(missing.body.error.code).toBe("bluesky_account_not_found");
    expect((await ctx.call("POST", `${W}/sns/bluesky/connect`, { handle: "not a handle" })).status).toBe(400);

    // DID ドキュメントが、そのハンドルを名乗っていない（双方向の確かめ）
    fake.bs.didDoc = () => json({ id: DID, alsoKnownAs: ["at://someone-else.example.com"], service: [{ id: "#atproto_pds", serviceEndpoint: PDS }] });
    expect((await ctx.call("POST", `${W}/sns/bluesky/connect`, { handle: HANDLE })).body.error.code).toBe("bluesky_account_not_found");
    // PDS が https でない・内側のアドレスなら、問い合わせない
    fake.bs.didDoc = () => json({ id: DID, alsoKnownAs: [`at://${HANDLE}`], service: [{ id: "#atproto_pds", serviceEndpoint: "http://169.254.169.254" }] });
    expect((await ctx.call("POST", `${W}/sns/bluesky/connect`, { handle: HANDLE })).body.error.code).toBe("bluesky_account_not_found");
    expect(fake.count("/oauth/par")).toBe(0);
  });

  it("does not connect when the state or the issuer does not match, the user cancels, or the code is refused", async () => {
    const fake = await setupWithBluesky();
    expect((await roundTrip({ query: () => `state=forged&iss=${encodeURIComponent(AS)}&code=c` })).location).toBe(`${SNS_TAB}?bluesky=expired`);
    expect((await roundTrip({ query: (s) => `state=${s}&iss=${encodeURIComponent(AS)}&error=access_denied` })).location).toBe(`${SNS_TAB}?bluesky=denied`);
    expect((await roundTrip({ query: (s) => `state=${s}&iss=${encodeURIComponent("https://evil.example.com")}&code=c` })).location).toBe(`${SNS_TAB}?bluesky=failed`);
    expect((await roundTrip({ query: (s) => `state=${s}&code=c` })).location).toBe(`${SNS_TAB}?bluesky=failed`);
    expect(fake.count("/oauth/token")).toBe(0);

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    fake.bs.token = () => json({ error: "invalid_grant", error_description: "Invalid code" }, 400);
    expect((await roundTrip()).location).toBe(`${SNS_TAB}?bluesky=failed`);
    // DPoP に結びつかないトークンは使わない
    fake.bs.token = () => json({ access_token: "a", token_type: "Bearer", refresh_token: "r", expires_in: 60, scope: BLUESKY_SCOPE, sub: DID });
    expect((await roundTrip()).location).toBe(`${SNS_TAB}?bluesky=failed`);
    warn.mockRestore();
    expect(await account()).toBeUndefined();

    expect((await ctx.app.request("/auth/bluesky/callback?state=a&code=b")).status).toBe(400);
  });

  it("checks again, on the way back, that the same person is still an admin of the wiki", async () => {
    const fake = await setupWithBluesky();
    const admin = await ctx.addUser("wiki-admin@example.com", { wiki: "admin" });
    // wiki には管理者が1人は残るので、もう1人の管理者を置いてから、認可を始めた人を編集者にする
    await ctx.addUser("other-admin@example.com", { wiki: "admin" });
    const start = await admin.call("POST", `${W}/sns/bluesky/connect`, { handle: HANDLE });
    const cookie = /wiki_bluesky_oauth=([^;]+)/.exec(start.headers.get("set-cookie")!)![1]!;
    const state = new URLSearchParams(atobState(cookie)).get("state")!;
    const patched = await ctx.call("PATCH", `${W}/members/${admin.user.id}`, { role: "editor" });
    expect(patched.status, JSON.stringify(patched.body)).toBe(200);
    const session = await issueSession(ctx.db, ctx.config.sessionSecret, admin.user.id);
    const res = await ctx.app.request(`/auth/bluesky/callback?state=${state}&iss=${encodeURIComponent(AS)}&code=c`, {
      headers: { cookie: `${SESSION_COOKIE}=${session}; ${BLUESKY_OAUTH_COOKIE}=${cookie}` },
    });
    expect(res.headers.get("location")).toBe(`${SNS_TAB}?bluesky=forbidden`);
    expect(fake.count("/oauth/token")).toBe(0);

    const editor = await ctx.addUser("editor@example.com", { wiki: "editor" });
    expect((await editor.call("POST", `${W}/sns/bluesky/connect`, { handle: HANDLE })).status).toBe(403);
    expect((await editor.call("POST", `${W}/sns/bluesky/test-post`, { text: "テスト" })).status).toBe(403);
    expect((await editor.call("POST", `${W}/sns/bluesky/disconnect`)).status).toBe(403);
  });

  it("posts a test post with a DPoP-bound token and records it without the text", async () => {
    const fake = await setupWithBluesky();
    await roundTrip();
    const res = await ctx.call("POST", `${W}/sns/bluesky/test-post`, { text: "  連携のテストです https://wiki.example.com/a  " });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ id: `at://${DID}/app.bsky.feed.post/3kabcdefg2k2a`, url: `https://bsky.app/profile/${HANDLE}/post/3kabcdefg2k2a` });

    // PDS にも nonce を求められたら、1回だけ送り直す
    expect(fake.count("/com.atproto.repo.createRecord")).toBe(2);
    const post = fake.last("/com.atproto.repo.createRecord");
    expect(post.authorization).toBe("DPoP access-1");
    const ath = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode("access-1"))).toString("base64url");
    expect(post.dpop!.payload).toMatchObject({ htm: "POST", htu: `${PDS}/xrpc/com.atproto.repo.createRecord`, nonce: "pds-nonce-1", ath });
    expect(post.body).toMatchObject({
      repo: DID,
      collection: "app.bsky.feed.post",
      record: {
        $type: "app.bsky.feed.post",
        text: "連携のテストです https://wiki.example.com/a",
        facets: [{ index: { byteStart: 25, byteEnd: 51 }, features: [{ $type: "app.bsky.richtext.facet#link", uri: "https://wiki.example.com/a" }] }],
      },
    });
    expect(typeof post.body!.record.createdAt).toBe("string");

    const audit = await ctx.call("GET", `${W}/audit-logs`);
    const entry = (audit.body.entries as AuditLogEntry[]).find((e) => e.action === "sns_test_post")!;
    expect(auditSentenceText(entry)).toBe(`Bluesky のアカウント（@${HANDLE}）にテスト投稿をしました`);
    expect(JSON.stringify(entry)).not.toContain("連携のテスト");
  });

  it("counts the length in graphemes (300) before asking bluesky", async () => {
    const fake = await setupWithBluesky();
    await roundTrip();
    expect((await ctx.call("POST", `${W}/sns/bluesky/test-post`, { text: "   " })).status).toBe(400);
    expect((await ctx.call("POST", `${W}/sns/bluesky/test-post`, { text: "あ".repeat(301) })).status).toBe(400);
    expect((await ctx.call("POST", `${W}/sns/bluesky/test-post`, { text: "👨‍👩‍👧".repeat(300) })).status).toBe(201);
    expect((await ctx.call("POST", `${W}/sns/bluesky/test-post`, { text: "あ".repeat(300) })).status).toBe(201);
    // 最初のポストだけ、PDS に nonce を求められて送り直す（2回）
    expect(fake.count("/com.atproto.repo.createRecord")).toBe(4);
  });

  it("refreshes an expired access token with the same DPoP key and keeps the new refresh token", async () => {
    const fake = await setupWithBluesky();
    await roundTrip();
    const connectKey = fake.last("/oauth/token").dpop!.jwk;
    await ctx.db.update(wikiSnsAccounts).set({ expiresAt: new Date(Date.now() - 1000) });

    expect((await ctx.call("POST", `${W}/sns/bluesky/test-post`, { text: "1回目" })).status).toBe(201);
    const refresh = fake.last("/oauth/token");
    expect(refresh.body).toMatchObject({ grant_type: "refresh_token", refresh_token: "refresh-1", client_id: BLUESKY_CONFIG.clientId });
    expect(refresh.dpop!.jwk).toEqual(connectKey);
    expect(fake.last("/com.atproto.repo.createRecord").authorization).toBe("DPoP access-2");

    const row = (await account())!;
    expect(await decryptToken(TOKEN_KEY, row.refreshTokenEnc!, `${row.wikiId}:bluesky`)).toBe("refresh-2");
    expect(row.expiresAt.getTime()).toBeGreaterThan(Date.now());

    const before = fake.bs.calls.filter((c) => c.url === `${AS}/oauth/token`).length;
    expect((await ctx.call("POST", `${W}/sns/bluesky/test-post`, { text: "2回目" })).status).toBe(201);
    expect(fake.bs.calls.filter((c) => c.url === `${AS}/oauth/token`).length).toBe(before);
  });

  it("tells what went wrong when bluesky refuses", async () => {
    const fake = await setupWithBluesky();
    expect((await ctx.call("POST", `${W}/sns/bluesky/test-post`, { text: "まだ" })).body.error.code).toBe("sns_not_connected");
    await roundTrip();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    fake.bs.post = () => json({ error: "InvalidRequest", message: "Record/text must not be longer than 300 graphemes" }, 400);
    const rejected = await ctx.call("POST", `${W}/sns/bluesky/test-post`, { text: "秘密の本文" });
    expect(rejected.status).toBe(422);
    expect(rejected.body.error).toMatchObject({ code: "bluesky_rejected", details: { detail: "Record/text must not be longer than 300 graphemes" } });
    expect(warn).toHaveBeenCalledWith("bluesky post failed: forbidden (400)");
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/access-|refresh-|秘密の本文/);

    fake.bs.post = () => json({ error: "RateLimitExceeded" }, 429);
    expect((await ctx.call("POST", `${W}/sns/bluesky/test-post`, { text: "多すぎ" })).body.error.code).toBe("bluesky_rate_limited");
    fake.bs.post = () => json({ error: "InternalServerError" }, 500);
    const down = await ctx.call("POST", `${W}/sns/bluesky/test-post`, { text: "障害" });
    expect(down.status).toBe(502);
    expect(down.body.error.code).toBe("bluesky_unavailable");

    // Bluesky の側で許可を取り消された：アクセストークンも、更新用のトークンも通らない
    fake.bs.post = () => json({ error: "invalid_token" }, 401, { "www-authenticate": 'DPoP error="invalid_token"' });
    expect((await ctx.call("POST", `${W}/sns/bluesky/test-post`, { text: "外された" })).body.error.code).toBe("bluesky_reauth_required");
    await ctx.db.update(wikiSnsAccounts).set({ expiresAt: new Date(Date.now() - 1000) });
    fake.bs.token = () => json({ error: "invalid_grant" }, 400);
    const expired = await ctx.call("POST", `${W}/sns/bluesky/test-post`, { text: "外された" });
    expect(expired.status).toBe(409);
    expect(expired.body.error.code).toBe("bluesky_reauth_required");
    warn.mockRestore();
  });

  it("disconnects: removes the row, revokes the token, and still disconnects when bluesky is down", async () => {
    const fake = await setupWithBluesky();
    await roundTrip();
    const res = await ctx.call<SnsStatus>("POST", `${W}/sns/bluesky/disconnect`);
    expect(res.body.bluesky).toEqual({ available: true, account: null });
    expect(await account()).toBeUndefined();
    const revoke = fake.last("/oauth/revoke");
    expect(revoke.body).toMatchObject({ token: "refresh-1", client_id: BLUESKY_CONFIG.clientId });
    expect(revoke.dpop).not.toBeNull();
    expect(await snsAudit()).toEqual([`Bluesky のアカウント（@${HANDLE}）の連携を解除しました`, `Bluesky のアカウント（@${HANDLE}）を連携しました`]);

    await roundTrip();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    fake.bs.revoke = () => json({ error: "server_error" }, 503);
    expect((await ctx.call("POST", `${W}/sns/bluesky/disconnect`)).status).toBe(200);
    warn.mockRestore();
    expect(await account()).toBeUndefined();
  });

  it("keeps x and bluesky apart in the same wiki", async () => {
    const x = {
      authorizationUrl: () => "https://x.com/i/oauth2/authorize",
      exchangeCode: async () => ({ accessToken: "x-access", refreshToken: "x-refresh", expiresAt: new Date(Date.now() + 7200_000), scopes: "tweet.write" }),
      refresh: async () => {
        throw new Error("unused");
      },
      me: async () => ({ id: "1", username: "my_wiki", name: "X の wiki" }),
      createPost: async () => ({ id: "10" }),
      revoke: async () => {},
    };
    const fake = fakeBluesky();
    ctx = await setup({
      x,
      blueskyFetch: fake.fetchImpl,
      config: { bluesky: BLUESKY_CONFIG, x: { clientId: "c", clientSecret: "s", redirectUri: "http://admin.test/api/auth/x/callback", tokenKey: TOKEN_KEY } },
    });
    await roundTrip();
    const xStart = await ctx.call("POST", `${W}/sns/x/connect`);
    const xCookie = /wiki_x_oauth=([^;]+)/.exec(xStart.headers.get("set-cookie")!)![1]!;
    const xState = new URL(xStart.body.url).searchParams.get("state") ?? JSON.parse(Buffer.from(xCookie.split(".")[1]!, "base64url").toString()).state;
    const session = await issueSession(ctx.db, ctx.config.sessionSecret, ctx.owner.id);
    await ctx.app.request(`/auth/x/callback?state=${xState}&code=c`, { headers: { cookie: `${SESSION_COOKIE}=${session}; wiki_x_oauth=${xCookie}` } });

    const status = (await ctx.call<SnsStatus>("GET", `${W}/sns`)).body;
    expect(status.x.account?.username).toBe("my_wiki");
    expect(status.bluesky.account?.username).toBe(HANDLE);
    expect((await ctx.call("POST", `${W}/sns/x/test-post`, { text: "X へ" })).body.url).toBe("https://x.com/my_wiki/status/10");
    expect(fake.count("/com.atproto.repo.createRecord")).toBe(0);

    await ctx.call("POST", `${W}/sns/bluesky/disconnect`);
    const after = (await ctx.call<SnsStatus>("GET", `${W}/sns`)).body;
    expect(after.bluesky.account).toBeNull();
    expect(after.x.account?.username).toBe("my_wiki");
  });
});

describe("sns: bluesky helpers", () => {
  it("accepts only public https origins from outside", () => {
    expect(publicHttpsOrigin("https://pds.example.com/")).toBe("https://pds.example.com");
    expect(publicHttpsOrigin("http://pds.example.com")).toBeNull();
    expect(publicHttpsOrigin("https://localhost")).toBeNull();
    expect(publicHttpsOrigin("https://10.0.0.1")).toBeNull();
    expect(publicHttpsOrigin("https://[::1]")).toBeNull();
    expect(publicHttpsOrigin("https://user:pass@pds.example.com")).toBeNull();
    expect(publicHttpsOrigin(42)).toBeNull();
  });

  it("makes link facets with UTF-8 byte offsets, leaving out trailing punctuation", () => {
    expect(linkFacets("見て https://a.example/x。")).toEqual([
      { index: { byteStart: 7, byteEnd: 26 }, features: [{ $type: "app.bsky.richtext.facet#link", uri: "https://a.example/x" }] },
    ]);
    expect(linkFacets("リンクなし")).toEqual([]);
  });
});
