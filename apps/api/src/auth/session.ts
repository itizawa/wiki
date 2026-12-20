import { and, eq, lte } from "drizzle-orm";
import { jwtVerify, SignJWT } from "jose";
import type { Db } from "../db/client";
import { sessions } from "../db/schema";

/**
 * Cookie のもとの名前。http の手元の開発ではこのまま使う。実際に読み書きする名前は `cookieName` で決める。
 * https では、`__Host-` を付ける前に使っていた古い名前でもあり、読み取らずに消す（`auth/routes.ts` の `clearLegacyCookies`）。
 */
export const SESSION_COOKIE = "wiki_session";
export const OAUTH_COOKIE = "wiki_oauth";
/** X 連携の認可の state と PKCE の値を運ぶ Cookie。Google のログインと同時に進めても上書きし合わないよう、別の名前にする */
export const X_OAUTH_COOKIE = "wiki_x_oauth";
/** Bluesky 連携の認可の state・PKCE・DPoP の鍵などを運ぶ Cookie */
export const BLUESKY_OAUTH_COOKIE = "wiki_bluesky_oauth";
/** 「全体の管理」の Google 連携の認可の state を運ぶ Cookie（ログインの Cookie とは別の名前） */
export const GOOGLE_DATA_OAUTH_COOKIE = "wiki_google_data_oauth";

/**
 * 読み書きする Cookie の名前。https では `__Host-` を付け、兄弟のサブドメイン（公開サイト）から
 * `Domain` 付きで同じ名前の Cookie を植えられないようにする（ブラウザが `Secure`・`Path=/`・`Domain` なしのものだけを受け付ける）。
 * http（手元の開発）では `__Host-` の Cookie をブラウザが受け付けないので、もとの名前のままにする。
 */
export function cookieName(
  base: typeof SESSION_COOKIE | typeof OAUTH_COOKIE | typeof X_OAUTH_COOKIE | typeof BLUESKY_OAUTH_COOKIE | typeof GOOGLE_DATA_OAUTH_COOKIE,
  secure: boolean,
): string {
  return secure ? `__Host-${base}` : base;
}
export const SESSION_TTL_SEC = 60 * 60 * 24 * 7;

const key = (secret: string) => new TextEncoder().encode(secret);

export type SessionClaims = { userId: string; sessionId: string };

/**
 * セッションにはユーザーの ID と、セッションの行（`sessions`）の ID だけを入れる。ユーザーとメンバーかどうかは、リクエストのたびに DB で確かめる。
 * 行の ID が無いもの（メールアドレスを入れていた頃・セッションの行を持つ前のもの）は通らない（一度ログインし直す）。
 */
export async function signSession(secret: string, claims: SessionClaims): Promise<string> {
  return new SignJWT({ uid: claims.userId, sid: claims.sessionId, typ: "session" })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(`${SESSION_TTL_SEC}s`)
    .sign(key(secret));
}

export async function verifySession(secret: string, token: string): Promise<SessionClaims | null> {
  try {
    const { payload } = await jwtVerify(token, key(secret), { algorithms: ["HS256"] });
    if (payload.typ !== "session" || typeof payload.uid !== "string" || typeof payload.sid !== "string") return null;
    return { userId: payload.uid, sessionId: payload.sid };
  } catch {
    return null;
  }
}

/** セッションの行を作り、Cookie に入れるトークンを返す。その人の期限切れの行は、ここで消す。 */
export async function issueSession(db: Db, secret: string, userId: string): Promise<string> {
  const now = new Date();
  await db.delete(sessions).where(and(eq(sessions.userId, userId), lte(sessions.expiresAt, now)));
  const [row] = await db
    .insert(sessions)
    .values({ userId, expiresAt: new Date(now.getTime() + SESSION_TTL_SEC * 1000) })
    .returning({ id: sessions.id });
  return signSession(secret, { userId, sessionId: row!.id });
}

/**
 * OAuthの state / nonce を短命の署名付きCookieに入れて往復させる。
 * 招待リンクから来たときは、その値も入れてログインをまたいで引き継ぐ。
 */
export type OAuthState = { state: string; nonce: string; invite?: string; next?: string };

export async function signOAuthState(secret: string, data: OAuthState): Promise<string> {
  return new SignJWT({ ...data, typ: "oauth" })
    .setProtectedHeader({ alg: "HS256" })
    .setExpirationTime("10m")
    .sign(key(secret));
}

export async function verifyOAuthState(
  secret: string,
  token: string,
): Promise<OAuthState | null> {
  try {
    const { payload } = await jwtVerify(token, key(secret), { algorithms: ["HS256"] });
    if (payload.typ !== "oauth" || typeof payload.state !== "string" || typeof payload.nonce !== "string") return null;
    return {
      state: payload.state,
      nonce: payload.nonce,
      ...(typeof payload.invite === "string" && { invite: payload.invite }),
      ...(typeof payload.next === "string" && { next: payload.next }),
    };
  } catch {
    return null;
  }
}

/**
 * X 連携の認可を始めたときの値。短命の署名付き Cookie に入れて往復させる。
 * どの wiki に、だれがつなごうとしたかも入れ、戻ってきたときに同じ人かを確かめる。
 */
export type XOAuthState = { state: string; codeVerifier: string; wikiKey: string; userId: string };

export async function signXOAuthState(secret: string, data: XOAuthState): Promise<string> {
  return new SignJWT({ state: data.state, cv: data.codeVerifier, wiki: data.wikiKey, uid: data.userId, typ: "x_oauth" })
    .setProtectedHeader({ alg: "HS256" })
    .setExpirationTime("10m")
    .sign(key(secret));
}

export async function verifyXOAuthState(secret: string, token: string): Promise<XOAuthState | null> {
  try {
    const { payload } = await jwtVerify(token, key(secret), { algorithms: ["HS256"] });
    const { state, cv, wiki, uid } = payload;
    if (payload.typ !== "x_oauth" || typeof state !== "string" || typeof cv !== "string" || typeof wiki !== "string" || typeof uid !== "string") return null;
    return { state, codeVerifier: cv, wikiKey: wiki, userId: uid };
  } catch {
    return null;
  }
}

/**
 * Bluesky 連携の認可を始めたときの値。X と同じく、どの wiki に、だれがつなごうとしたかも入れる。
 * 認可サーバー（issuer）と、入れたハンドルの DID・PDS は、戻ってきたときに同じ相手かを確かめるのに使う。
 * DPoP の秘密鍵は、`SNS_TOKEN_KEY` で暗号化したもの（`dpopKeyEnc`）だけを入れる（Cookie は署名するだけで、中身は読めるため）。
 */
export type BlueskyOAuthState = XOAuthState & { issuer: string; did: string; pdsUrl: string; dpopKeyEnc: string };

export async function signBlueskyOAuthState(secret: string, data: BlueskyOAuthState): Promise<string> {
  return new SignJWT({
    state: data.state,
    cv: data.codeVerifier,
    wiki: data.wikiKey,
    uid: data.userId,
    iss_: data.issuer,
    did: data.did,
    pds: data.pdsUrl,
    dk: data.dpopKeyEnc,
    typ: "bluesky_oauth",
  })
    .setProtectedHeader({ alg: "HS256" })
    .setExpirationTime("10m")
    .sign(key(secret));
}

export async function verifyBlueskyOAuthState(secret: string, token: string): Promise<BlueskyOAuthState | null> {
  try {
    const { payload } = await jwtVerify(token, key(secret), { algorithms: ["HS256"] });
    const { state, cv, wiki, uid, iss_, did, pds, dk } = payload;
    const strings = [state, cv, wiki, uid, iss_, did, pds, dk];
    if (payload.typ !== "bluesky_oauth" || !strings.every((v) => typeof v === "string")) return null;
    return {
      state: state as string,
      codeVerifier: cv as string,
      wikiKey: wiki as string,
      userId: uid as string,
      issuer: iss_ as string,
      did: did as string,
      pdsUrl: pds as string,
      dpopKeyEnc: dk as string,
    };
  } catch {
    return null;
  }
}

/** 「全体の管理」の Google 連携の認可を始めたときの値。だれが始めたかも入れ、戻ってきたときに同じ人かを確かめる */
export type GoogleDataOAuthState = { state: string; codeVerifier: string; userId: string };

export async function signGoogleDataOAuthState(secret: string, data: GoogleDataOAuthState): Promise<string> {
  return new SignJWT({ state: data.state, cv: data.codeVerifier, uid: data.userId, typ: "google_data_oauth" })
    .setProtectedHeader({ alg: "HS256" })
    .setExpirationTime("10m")
    .sign(key(secret));
}

export async function verifyGoogleDataOAuthState(secret: string, token: string): Promise<GoogleDataOAuthState | null> {
  try {
    const { payload } = await jwtVerify(token, key(secret), { algorithms: ["HS256"] });
    const { state, cv, uid } = payload;
    if (payload.typ !== "google_data_oauth" || typeof state !== "string" || typeof cv !== "string" || typeof uid !== "string") return null;
    return { state, codeVerifier: cv, userId: uid };
  } catch {
    return null;
  }
}

export function randomToken(bytes = 32): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return Buffer.from(buf).toString("base64url");
}
