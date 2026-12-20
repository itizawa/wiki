import { blueskyConnectInput, blueskyTestPostInput, snsTestPostInput, type SnsConnectResult, type SnsProvider } from "@wiki/shared";
import { Hono, type Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { auditActor, userActor } from "../audit/service";
import { sessionClaims } from "../auth/routes";
import {
  BLUESKY_OAUTH_COOKIE,
  cookieName,
  randomToken,
  signBlueskyOAuthState,
  signXOAuthState,
  verifyBlueskyOAuthState,
  verifyXOAuthState,
  X_OAUTH_COOKIE,
} from "../auth/session";
import { decryptToken, encryptToken } from "../crypto/token";
import type { AppEnv } from "../env";
import { HttpError } from "../errors";
import { blueskyDriver, type BlueskyGrant } from "../sns/bluesky";
import { createBlueskyClient, generateDpopKey, type BlueskyClient } from "../sns/bluesky-client";
import { SnsApiError, type SnsDriver } from "../sns/provider";
import { connectSns, disconnectSns, getSnsStatus, snsHttpError, testPostSns } from "../sns/service";
import { xDriver, type XGrant } from "../sns/x";
import { codeChallengeOf } from "../sns/x-client";
import { findSessionUserInWiki } from "../users/service";
import { parseJson } from "../validation";
import { requireWikiAdmin } from "./wikis";

function xDeps(c: Context<AppEnv>): SnsDriver<XGrant> | null {
  const { config, x } = c.get("deps");
  return config.x && x ? xDriver(x, config.x.tokenKey) : null;
}

function requireX(c: Context<AppEnv>): SnsDriver<XGrant> {
  const x = xDeps(c);
  if (!x) throw new HttpError(503, "x_not_configured", "X_CLIENT_ID / X_CLIENT_SECRET / SNS_TOKEN_KEY are not set");
  return x;
}

type BlueskyDeps = { client: BlueskyClient; driver: SnsDriver<BlueskyGrant>; tokenKey: string };

function blueskyDeps(c: Context<AppEnv>): BlueskyDeps | null {
  const { config, blueskyFetch } = c.get("deps");
  if (!config.bluesky) return null;
  const client = createBlueskyClient({ ...config.bluesky, fetchImpl: blueskyFetch ?? undefined });
  return { client, driver: blueskyDriver(client, config.bluesky.tokenKey), tokenKey: config.bluesky.tokenKey };
}

function requireBluesky(c: Context<AppEnv>): BlueskyDeps {
  const bluesky = blueskyDeps(c);
  if (!bluesky) throw new HttpError(503, "bluesky_not_configured", "BLUESKY_CLIENT_KEY / SNS_TOKEN_KEY are not set");
  return bluesky;
}

const status = (c: Context<AppEnv>) => getSnsStatus(c.get("deps").db, c.get("wiki").id, { x: xDeps(c) !== null, bluesky: blueskyDeps(c) !== null });

/** 認可の state と PKCE の値を入れた、短命の署名付き Cookie を置く（X・Bluesky で名前を分ける）。 */
function setOAuthCookie(c: Context<AppEnv>, base: typeof X_OAUTH_COOKIE | typeof BLUESKY_OAUTH_COOKIE, value: string) {
  const { config } = c.get("deps");
  setCookie(c, cookieName(base, config.secureCookies), value, { httpOnly: true, secure: config.secureCookies, sameSite: "Lax", path: "/", maxAge: 600 });
}

/** 認可を始めたときの Cookie を読んで消す。 */
function takeOAuthCookie(c: Context<AppEnv>, base: typeof X_OAUTH_COOKIE | typeof BLUESKY_OAUTH_COOKIE): string | undefined {
  const { config } = c.get("deps");
  const name = cookieName(base, config.secureCookies);
  const cookie = getCookie(c, name);
  deleteCookie(c, name, { path: "/", secure: config.secureCookies });
  return cookie;
}

/** SNS の失敗を、管理画面に返すエラーに直す。原因の切り分け用に、種類とステータスだけをログに残す。 */
function rethrowSnsError(provider: SnsProvider, step: string, err: unknown): never {
  if (err instanceof SnsApiError) console.warn(`${provider} ${step} failed: ${err.kind}${err.status ? ` (${err.status})` : ""}`);
  throw snsHttpError(err);
}

/**
 * /admin/w/:wikiKey/sns：wiki ごとの SNS 連携（X・Bluesky）。
 * 見るのも変えるのも、wiki の管理者（とオーナー）だけ。
 */
export const snsRoutes = new Hono<AppEnv>()
  .use("*", requireWikiAdmin)
  .get("/", async (c) => c.json(await status(c)))
  /**
   * X の認可を始める。state と PKCE の値を短命の署名付き Cookie に入れ、X の認可の画面の URL を返す（管理画面がそこへ移る）。
   * GET のリンクにしないのは、ほかのサイトから踏ませて認可を始めさせないため（POST は管理画面のオリジンからだけ通る）。
   */
  .post("/x/connect", async (c) => {
    requireX(c);
    const { config, x } = c.get("deps");
    const state = randomToken();
    const codeVerifier = randomToken(48);
    setOAuthCookie(c, X_OAUTH_COOKIE, await signXOAuthState(config.sessionSecret, { state, codeVerifier, wikiKey: c.get("wiki").key, userId: c.get("user").id }));
    return c.json({ url: x!.authorizationUrl({ state, codeChallenge: await codeChallengeOf(codeVerifier) }) });
  })
  .post("/x/disconnect", async (c) => {
    await disconnectSns(c.get("deps").db, "x", xDeps(c), c.get("wiki"), auditActor(c));
    return c.json(await status(c));
  })
  /** つないだアカウントに、指定の文面を1件ポストする（連携が働いているかを確かめる）。 */
  .post("/x/test-post", async (c) => {
    const x = requireX(c);
    const { text } = await parseJson(c, snsTestPostInput);
    return c.json(await testPostSns(c.get("deps").db, x, c.get("wiki"), auditActor(c), text), 201);
  })
  /**
   * Bluesky の認可を始める。入れたハンドルから、DID・PDS・認可サーバーを引き、DPoP の鍵を作って、認可の要求を認可サーバーに預ける（PAR）。
   * state・PKCE・DPoP の鍵（暗号化したもの）などを短命の署名付き Cookie に入れ、認可の画面の URL を返す。
   */
  .post("/bluesky/connect", async (c) => {
    const { client, tokenKey } = requireBluesky(c);
    const { config } = c.get("deps");
    const { handle } = await parseJson(c, blueskyConnectInput);
    const state = randomToken();
    const codeVerifier = randomToken(48);
    try {
      const identity = await client.resolveIdentity(handle);
      const issuer = await client.authServerOf(identity.pdsUrl);
      const dpopKey = await generateDpopKey();
      const url = await client.authorize({ issuer, loginHint: identity.handle, state, codeChallenge: await codeChallengeOf(codeVerifier), dpopKey });
      const cookie = await signBlueskyOAuthState(config.sessionSecret, {
        state,
        codeVerifier,
        wikiKey: c.get("wiki").key,
        userId: c.get("user").id,
        issuer,
        did: identity.did,
        pdsUrl: identity.pdsUrl,
        dpopKeyEnc: await encryptToken(tokenKey, dpopKey, `oauth:${state}`),
      });
      setOAuthCookie(c, BLUESKY_OAUTH_COOKIE, cookie);
      return c.json({ url });
    } catch (err) {
      rethrowSnsError("bluesky", "connect", err);
    }
  })
  .post("/bluesky/disconnect", async (c) => {
    await disconnectSns(c.get("deps").db, "bluesky", blueskyDeps(c)?.driver ?? null, c.get("wiki"), auditActor(c));
    return c.json(await status(c));
  })
  .post("/bluesky/test-post", async (c) => {
    const { driver } = requireBluesky(c);
    const { text } = await parseJson(c, blueskyTestPostInput);
    return c.json(await testPostSns(c.get("deps").db, driver, c.get("wiki"), auditActor(c), text), 201);
  });

/**
 * 認可を始めた人が、いまもログインしていて、その wiki の管理者かを確かめ直す（SNS の画面にいる間に変わりうる）。
 * 確かめられたら、その wiki を返す。
 */
async function sameAdmin(c: Context<AppEnv>, saved: { wikiKey: string; userId: string }) {
  const claims = await sessionClaims(c);
  const found = claims && (await findSessionUserInWiki(c.get("deps").db, claims, saved.wikiKey));
  if (!found || found.user.id !== saved.userId || !found.wiki || found.wiki.archivedAt || found.role !== "admin") return null;
  return found as typeof found & { wiki: NonNullable<typeof found.wiki> };
}

/**
 * /auth/x/callback：X の認可の画面から戻ってくる所。X に登録するコールバック URL は1つなので、wiki は経路に入れず、
 * 認可を始めたときの Cookie から引く。結果は、その wiki の「設定」の「SNS」タブに `?x=` で渡す。
 */
export const xCallbackRoutes = new Hono<AppEnv>().get("/callback", async (c) => {
  const { config, db } = c.get("deps");
  const cookie = takeOAuthCookie(c, X_OAUTH_COOKIE);
  const saved = cookie ? await verifyXOAuthState(config.sessionSecret, cookie) : null;
  // どの wiki から始めたかが分からないので、戻る先を決められない
  if (!saved) throw new HttpError(400, "invalid_state", "x authorization session expired; try again");
  const back = (result: SnsConnectResult) => c.redirect(`${config.adminOrigin}/w/${saved.wikiKey}/settings/sns?x=${result}`);

  if (c.req.query("state") !== saved.state) return back("expired");
  const x = xDeps(c);
  if (!x) return back("failed");
  // X の画面で「キャンセル」を押すと、code の代わりに error=access_denied が付いて戻る
  const code = c.req.query("code");
  if (!code) return back(c.req.query("error") === "access_denied" ? "denied" : "failed");

  const found = await sameAdmin(c, saved);
  if (!found) return back("forbidden");

  try {
    await connectSns(db, x, found.wiki, userActor(found.user), { code, codeVerifier: saved.codeVerifier });
  } catch (err) {
    if (!(err instanceof SnsApiError)) throw err;
    console.warn(`x connect failed: ${err.kind}${err.status ? ` (${err.status})` : ""}`);
    return back("failed");
  }
  return back("connected");
});

/**
 * /auth/bluesky/*：Bluesky の認可まわりで、ログインせずに開かれる所。
 * - client-metadata.json：atproto の OAuth の client metadata（client_id はこの URL）。認可サーバーが読みに来る
 * - loopback-callback：手元（loopback client）の戻り先。127.0.0.1 に戻ってくるので、Cookie のある管理画面のオリジンへ移し直す
 * - callback：認可の画面から戻ってくる所。結果は、その wiki の「設定」の「SNS」タブに `?bluesky=` で渡す
 */
export const blueskyCallbackRoutes = new Hono<AppEnv>()
  .get("/client-metadata.json", async (c) => {
    const bluesky = blueskyDeps(c);
    const metadata = bluesky && (await bluesky.client.clientMetadata());
    if (!metadata) throw new HttpError(404, "not_found", "bluesky is not configured as a confidential client");
    c.header("cache-control", "public, max-age=600");
    return c.json(metadata);
  })
  .get("/loopback-callback", (c) => {
    const { config } = c.get("deps");
    if (!config.bluesky || config.bluesky.clientKey) throw new HttpError(404, "not_found", "not a loopback client");
    const query = new URL(c.req.url).search;
    return c.redirect(`${config.adminOrigin}/api/auth/bluesky/callback${query}`);
  })
  .get("/callback", async (c) => {
    const { config, db } = c.get("deps");
    const cookie = takeOAuthCookie(c, BLUESKY_OAUTH_COOKIE);
    const saved = cookie ? await verifyBlueskyOAuthState(config.sessionSecret, cookie) : null;
    if (!saved) throw new HttpError(400, "invalid_state", "bluesky authorization session expired; try again");
    const back = (result: SnsConnectResult) => c.redirect(`${config.adminOrigin}/w/${saved.wikiKey}/settings/sns?bluesky=${result}`);

    if (c.req.query("state") !== saved.state) return back("expired");
    const bluesky = blueskyDeps(c);
    if (!bluesky) return back("failed");
    const code = c.req.query("code");
    if (!code) return back(c.req.query("error") === "access_denied" ? "denied" : "failed");
    // 戻ってきた応答を出した認可サーバーが、始めたときの相手と同じであること（RFC 9207）
    if (c.req.query("iss") !== saved.issuer) return back("failed");
    const dpopKey = await decryptToken(bluesky.tokenKey, saved.dpopKeyEnc, `oauth:${saved.state}`);
    if (!dpopKey) return back("expired");

    const found = await sameAdmin(c, saved);
    if (!found) return back("forbidden");

    try {
      await connectSns(db, bluesky.driver, found.wiki, userActor(found.user), {
        code,
        codeVerifier: saved.codeVerifier,
        issuer: saved.issuer,
        did: saved.did,
        pdsUrl: saved.pdsUrl,
        dpopKey,
      });
    } catch (err) {
      if (!(err instanceof SnsApiError)) throw err;
      console.warn(`bluesky connect failed: ${err.kind}${err.status ? ` (${err.status})` : ""}`);
      return back("failed");
    }
    return back("connected");
  });
