import { isRecord } from "@wiki/shared";
import { calculateJwkThumbprint, exportJWK, generateKeyPair, importJWK, SignJWT, type JWK } from "jose";
import { jsonOrNull } from "../externalJson";
import { SnsApiError, type SnsErrorKind } from "./provider";

/**
 * Bluesky（AT Protocol）の API と OAuth。
 * - つなぐアカウントは、ハンドル → DID → DID ドキュメント → PDS → PDS が頼る認可サーバー、の順に引く
 * - 認可は atproto の OAuth（PAR・PKCE・DPoP）。本番は confidential client（`private_key_jwt`。鍵は `BLUESKY_CLIENT_KEY`）で、
 *   client metadata は `/api/auth/bluesky/client-metadata.json` で配る。手元（http://localhost）は loopback client（public）
 * - トークンは DPoP の鍵に結びつく。鍵はつないだアカウントごとに作り、トークンと同じく暗号化して DB に持つ
 * `@atproto/oauth-client` は使わない（セッションを DID ごとに1つ持つ作りで、同じアカウントを wiki ごとに別々につなげないため。
 * 必要な処理は `jose` だけで書ける）。
 */

/** ポストに要る権限。atproto の OAuth の、いまの Bluesky で使える範囲（細かい権限はまだ広く使えない） */
export const BLUESKY_SCOPE = "atproto transition:generic";
/** ハンドルの解決とプロフィールの読み出しに使う、Bluesky の公開の AppView（ログインは要らない） */
const APPVIEW_URL = "https://public.api.bsky.app";
/** did:plc の DID ドキュメントを配る所 */
const PLC_URL = "https://plc.directory";
/** 応答に期限が無いときに使う、アクセストークンの寿命 */
const DEFAULT_EXPIRES_IN_SEC = 300;
const TIMEOUT_MS = 10_000;

export type BlueskyIdentity = { did: string; handle: string; pdsUrl: string };
export type BlueskyTokens = { accessToken: string; refreshToken: string | null; expiresAt: Date; scopes: string; sub: string };

/** Bluesky の API の失敗。トークンや応答の本文は持たない（detail は Bluesky が返した短い説明だけ）。 */
export class BlueskyApiError extends SnsApiError {
  constructor(kind: SnsErrorKind, status: number | null, detail: string | null = null) {
    super("bluesky", kind, status, detail);
    this.name = "BlueskyApiError";
  }
}

/** Bluesky の API。テストでは `fetchImpl` を差し替える。 */
export type BlueskyClient = {
  /** ハンドル（か DID）から、DID・ハンドル・PDS を引く */
  resolveIdentity(handleOrDid: string): Promise<BlueskyIdentity>;
  /** PDS が頼る認可サーバー（issuer）を引く */
  authServerOf(pdsUrl: string): Promise<string>;
  /** 認可の要求を認可サーバーに預け（PAR）、利用者を送る認可の画面の URL を返す */
  authorize(params: { issuer: string; loginHint: string; state: string; codeChallenge: string; dpopKey: string }): Promise<string>;
  exchangeCode(params: { issuer: string; code: string; codeVerifier: string; dpopKey: string }): Promise<BlueskyTokens>;
  /** 更新用のトークンで、新しいトークンをもらう。古い更新用のトークンは、これで使えなくなる */
  refresh(params: { issuer: string; refreshToken: string; dpopKey: string }): Promise<BlueskyTokens>;
  /** トークンを無効にする（連携の解除） */
  revoke(params: { issuer: string; token: string; dpopKey: string }): Promise<void>;
  /** 表示名とハンドル（公開のプロフィール） */
  profile(did: string): Promise<{ handle: string; displayName: string }>;
  /** ポストする。返すのはポストの AT URI */
  createPost(params: { pdsUrl: string; accessToken: string; dpopKey: string; did: string; text: string }): Promise<{ uri: string }>;
  /** confidential client の client metadata（loopback client では null） */
  clientMetadata(): Promise<Record<string, unknown> | null>;
};

export type BlueskyClientOptions = {
  clientId: string;
  redirectUri: string;
  /** confidential client の秘密鍵（ES256 の JWK）。null なら public client（loopback） */
  clientKey: JWK | null;
  /** client metadata に載せる、この管理画面の URL */
  clientUri: string;
  fetchImpl?: typeof fetch;
  now?: () => Date;
};

/** トークンを結びつける DPoP の鍵を作る（ES256）。返すのは秘密鍵の JWK の JSON（暗号化して持つ）。 */
export async function generateDpopKey(): Promise<string> {
  const { privateKey } = await generateKeyPair("ES256", { extractable: true });
  return JSON.stringify(await exportJWK(privateKey));
}

const publicJwk = ({ kty, crv, x, y }: JWK): JWK => ({ kty, crv, x, y });
const randomId = () => Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64url");

/**
 * 外から引いた URL（DID ドキュメントの PDS・認可サーバー）を確かめる。https で、IP アドレスや localhost でないものだけを使い、
 * 末尾の `/` を落としたオリジンを返す（管理画面の外の、内側のネットワークへ問い合わせさせない）。
 */
export function publicHttpsOrigin(value: unknown): string | null {
  if (typeof value !== "string") return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  const host = url.hostname;
  if (url.protocol !== "https:" || url.username || url.password || host === "localhost" || host.endsWith(".localhost")) return null;
  if (/^[\d.]+$/.test(host) || host.startsWith("[")) return null;
  return url.origin;
}

/** 本文の中の URL を、Bluesky のリンク（facet）にする。位置は UTF-8 のバイトで数える。 */
export function linkFacets(text: string): Record<string, unknown>[] {
  const encoder = new TextEncoder();
  const facets: Record<string, unknown>[] = [];
  for (const m of text.matchAll(/https?:\/\/[^\s　]+/g)) {
    const uri = m[0].replace(/[.,;:!?)\]」』）。、]+$/u, "");
    const byteStart = encoder.encode(text.slice(0, m.index)).length;
    facets.push({ index: { byteStart, byteEnd: byteStart + encoder.encode(uri).length }, features: [{ $type: "app.bsky.richtext.facet#link", uri }] });
  }
  return facets;
}

/** 失敗の応答から、短い説明だけを取り出す（`message`・`error_description`・`error` のどれか）。 */
async function detailOf(res: Response): Promise<string | null> {
  const body = await jsonOrNull(res.clone());
  if (!isRecord(body)) return null;
  const text = [body.message, body.error_description, body.error].find((v) => typeof v === "string" && v !== "");
  return typeof text === "string" ? text.slice(0, 300) : null;
}

/** DPoP の nonce を求められたか（認可サーバーは 400 の `use_dpop_nonce`、PDS は 401 の `WWW-Authenticate`）。 */
async function asksForNonce(res: Response): Promise<boolean> {
  if (res.status !== 400 && res.status !== 401) return false;
  if (res.headers.get("www-authenticate")?.includes("use_dpop_nonce")) return true;
  const body = await jsonOrNull(res.clone());
  return isRecord(body) && body.error === "use_dpop_nonce";
}

type Endpoints = { issuer: string; par: string; authorization: string; token: string; revocation: string | null };

export function createBlueskyClient(opts: BlueskyClientOptions): BlueskyClient {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const now = opts.now ?? (() => new Date());
  const nowSec = () => Math.floor(now().getTime() / 1000);
  /** サーバーごとの、最後にもらった DPoP の nonce（このクライアントを使う間だけ持つ） */
  const nonces = new Map<string, string>();
  let clientKid: Promise<string> | null = null;
  const kid = () => (clientKid ??= calculateJwkThumbprint(publicJwk(opts.clientKey!)));

  /** 失敗は種類に直して投げる。`kindOf` が null を返す応答は、そのまま返す */
  async function send(url: string, init: RequestInit): Promise<Response> {
    try {
      // 外のサーバーの転送には付いていかない（行き先を確かめた URL だけに問い合わせる）
      return await fetchImpl(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch {
      throw new BlueskyApiError("unavailable", null);
    }
  }

  async function getJson(url: string, notFound: SnsErrorKind = "unavailable"): Promise<Record<string, unknown>> {
    const res = await send(url, { headers: { accept: "application/json" } });
    if (!res.ok) throw new BlueskyApiError(res.status === 400 || res.status === 404 ? notFound : res.status === 429 ? "rate_limited" : "unavailable", res.status, await detailOf(res));
    const body = await jsonOrNull(res);
    if (isRecord(body)) return body;
    throw new BlueskyApiError("unavailable", res.status);
  }

  async function dpopProof(dpopKey: string, method: string, url: string, accessToken?: string): Promise<string> {
    const jwk = parseEcPrivateKey(dpopKey);
    // 鍵が読めなければ、結びついたトークンも使えない。連携し直すと、鍵ごと作り直される
    if (!jwk) throw new BlueskyApiError("unauthorized", null, "dpop key is not readable");
    const target = new URL(url);
    const htu = `${target.origin}${target.pathname}`;
    const nonce = nonces.get(target.origin);
    const ath = accessToken ? Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(accessToken))).toString("base64url") : undefined;
    return new SignJWT({ htm: method, htu, ...(nonce && { nonce }), ...(ath && { ath }) })
      .setProtectedHeader({ typ: "dpop+jwt", alg: "ES256", jwk: publicJwk(jwk) })
      .setJti(randomId())
      .setIssuedAt(nowSec())
      .sign(await importJWK(jwk, "ES256"));
  }

  /** DPoP を付けて送る。nonce を求められたら、もらった nonce で1回だけ送り直す */
  async function sendWithDpop(url: string, init: { method: string; headers: Record<string, string>; body: string | URLSearchParams }, dpopKey: string, accessToken?: string) {
    const origin = new URL(url).origin;
    for (let attempt = 0; ; attempt++) {
      const res = await send(url, { ...init, headers: { ...init.headers, dpop: await dpopProof(dpopKey, init.method, url, accessToken) } });
      const nonce = res.headers.get("dpop-nonce");
      if (nonce) nonces.set(origin, nonce);
      if (attempt === 0 && nonce && (await asksForNonce(res))) continue;
      return res;
    }
  }

  async function clientAuth(issuer: string): Promise<Record<string, string>> {
    if (!opts.clientKey) return { client_id: opts.clientId };
    const assertion = await new SignJWT({})
      .setProtectedHeader({ alg: "ES256", kid: await kid() })
      .setIssuer(opts.clientId)
      .setSubject(opts.clientId)
      .setAudience(issuer)
      .setJti(randomId())
      .setIssuedAt(nowSec())
      .setExpirationTime(nowSec() + 60)
      .sign(await importJWK(opts.clientKey, "ES256"));
    return { client_id: opts.clientId, client_assertion_type: "urn:ietf:params:oauth:client-assertion-type:jwt-bearer", client_assertion: assertion };
  }

  async function endpoints(issuer: string): Promise<Endpoints> {
    const meta = await getJson(`${issuer}/.well-known/oauth-authorization-server`);
    const url = (key: string) => {
      const value = meta[key];
      return typeof value === "string" && publicHttpsOrigin(value) ? value : null;
    };
    const [par, authorization, token] = [url("pushed_authorization_request_endpoint"), url("authorization_endpoint"), url("token_endpoint")];
    // 名乗った issuer が、問い合わせた先と同じであること（ほかの認可サーバーを名乗らせない）
    if (meta.issuer !== issuer || !par || !authorization || !token) throw new BlueskyApiError("unavailable", null, "invalid authorization server metadata");
    return { issuer, par, authorization, token, revocation: url("revocation_endpoint") };
  }

  /** 認可サーバー（PAR・トークン・無効化）へ、フォームで送る */
  async function postForm(issuer: string, url: string, params: Record<string, string>, dpopKey: string, tokenEndpoint: boolean): Promise<Response> {
    const body = new URLSearchParams({ ...params, ...(await clientAuth(issuer)) });
    const res = await sendWithDpop(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" }, body }, dpopKey);
    if (res.ok) return res;
    const kind: SnsErrorKind =
      res.status === 429 ? "rate_limited" : res.status === 400 || res.status === 401 ? (tokenEndpoint ? "unauthorized" : "forbidden") : "unavailable";
    throw new BlueskyApiError(kind, res.status, await detailOf(res));
  }

  async function tokens(res: Response): Promise<BlueskyTokens> {
    const body = await jsonOrNull(res);
    if (!isRecord(body)) throw new BlueskyApiError("unavailable", res.status);
    const { access_token, refresh_token, token_type, expires_in, scope, sub } = body;
    if (typeof access_token !== "string" || access_token === "" || typeof sub !== "string" || !sub.startsWith("did:")) throw new BlueskyApiError("unavailable", res.status);
    // DPoP に結びついていないトークンや、atproto の権限が無いトークンは使わない
    if (typeof token_type !== "string" || token_type.toLowerCase() !== "dpop" || typeof scope !== "string" || !scope.split(" ").includes("atproto")) {
      throw new BlueskyApiError("unavailable", res.status, "unexpected token response");
    }
    const expiresIn = typeof expires_in === "number" && expires_in > 0 ? expires_in : DEFAULT_EXPIRES_IN_SEC;
    return {
      accessToken: access_token,
      refreshToken: typeof refresh_token === "string" && refresh_token !== "" ? refresh_token : null,
      expiresAt: new Date(now().getTime() + expiresIn * 1000),
      scopes: scope,
      sub,
    };
  }

  async function didDocument(did: string): Promise<Record<string, unknown>> {
    if (/^did:plc:[a-z2-7]{24}$/.test(did)) return getJson(`${PLC_URL}/${did}`, "not_found");
    const host = did.slice("did:web:".length);
    const origin = did.startsWith("did:web:") && !host.includes(":") ? publicHttpsOrigin(`https://${host}`) : null;
    if (!origin) throw new BlueskyApiError("not_found", null, "unsupported did");
    return getJson(`${origin}/.well-known/did.json`, "not_found");
  }

  return {
    async resolveIdentity(handleOrDid) {
      const input = handleOrDid.replace(/^@/, "").toLowerCase();
      const did = input.startsWith("did:")
        ? input
        : (await getJson(`${APPVIEW_URL}/xrpc/com.atproto.identity.resolveHandle?handle=${encodeURIComponent(input)}`, "not_found")).did;
      if (typeof did !== "string" || !did.startsWith("did:")) throw new BlueskyApiError("not_found", null);
      const doc = await didDocument(did);
      if (doc.id !== did) throw new BlueskyApiError("not_found", null, "did document does not match");
      const handles = (Array.isArray(doc.alsoKnownAs) ? doc.alsoKnownAs : []).filter((v): v is string => typeof v === "string" && v.startsWith("at://")).map((v) => v.slice(5).toLowerCase());
      // ハンドルから引いたときは、DID ドキュメントの側も同じハンドルを名乗っていること（双方向の確かめ）
      if (!input.startsWith("did:") && !handles.includes(input)) throw new BlueskyApiError("not_found", null, "handle does not match the did document");
      const service = (Array.isArray(doc.service) ? doc.service : []).find((s) => isRecord(s) && (s.id === "#atproto_pds" || s.id === `${did}#atproto_pds`));
      const pdsUrl = isRecord(service) ? publicHttpsOrigin(service.serviceEndpoint) : null;
      if (!pdsUrl) throw new BlueskyApiError("not_found", null, "no pds in the did document");
      return { did, handle: input.startsWith("did:") ? (handles[0] ?? did) : input, pdsUrl };
    },

    async authServerOf(pdsUrl) {
      const meta = await getJson(`${pdsUrl}/.well-known/oauth-protected-resource`);
      const servers = Array.isArray(meta.authorization_servers) ? meta.authorization_servers : [];
      const issuer = publicHttpsOrigin(servers[0]);
      if (!issuer) throw new BlueskyApiError("unavailable", null, "no authorization server");
      return issuer;
    },

    async authorize({ issuer, loginHint, state, codeChallenge, dpopKey }) {
      const ep = await endpoints(issuer);
      const res = await postForm(
        issuer,
        ep.par,
        {
          response_type: "code",
          redirect_uri: opts.redirectUri,
          scope: BLUESKY_SCOPE,
          state,
          code_challenge: codeChallenge,
          code_challenge_method: "S256",
          login_hint: loginHint,
        },
        dpopKey,
        false,
      );
      const body = await jsonOrNull(res);
      if (!isRecord(body) || typeof body.request_uri !== "string") throw new BlueskyApiError("unavailable", res.status);
      const url = new URL(ep.authorization);
      url.search = new URLSearchParams({ client_id: opts.clientId, request_uri: body.request_uri }).toString();
      return url.toString();
    },

    async exchangeCode({ issuer, code, codeVerifier, dpopKey }) {
      const ep = await endpoints(issuer);
      return tokens(await postForm(issuer, ep.token, { grant_type: "authorization_code", code, redirect_uri: opts.redirectUri, code_verifier: codeVerifier }, dpopKey, true));
    },

    async refresh({ issuer, refreshToken, dpopKey }) {
      const ep = await endpoints(issuer);
      return tokens(await postForm(issuer, ep.token, { grant_type: "refresh_token", refresh_token: refreshToken }, dpopKey, true));
    },

    async revoke({ issuer, token, dpopKey }) {
      const ep = await endpoints(issuer);
      if (ep.revocation) await postForm(issuer, ep.revocation, { token }, dpopKey, false);
    },

    async profile(did) {
      const body = await getJson(`${APPVIEW_URL}/xrpc/app.bsky.actor.getProfile?actor=${encodeURIComponent(did)}`, "not_found");
      if (typeof body.handle !== "string") throw new BlueskyApiError("unavailable", null);
      return { handle: body.handle, displayName: typeof body.displayName === "string" && body.displayName ? body.displayName : body.handle };
    },

    async createPost({ pdsUrl, accessToken, dpopKey, did, text }) {
      const facets = linkFacets(text);
      const record = { $type: "app.bsky.feed.post", text, createdAt: now().toISOString(), ...(facets.length > 0 && { facets }) };
      const res = await sendWithDpop(
        `${pdsUrl}/xrpc/com.atproto.repo.createRecord`,
        {
          method: "POST",
          headers: { authorization: `DPoP ${accessToken}`, "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({ repo: did, collection: "app.bsky.feed.post", record }),
        },
        dpopKey,
        accessToken,
      );
      if (!res.ok) {
        const kind: SnsErrorKind = res.status === 401 ? "unauthorized" : res.status === 400 || res.status === 403 ? "forbidden" : res.status === 429 ? "rate_limited" : "unavailable";
        throw new BlueskyApiError(kind, res.status, await detailOf(res));
      }
      const body: unknown = await res.json();
      const uri = isRecord(body) ? body.uri : undefined;
      if (typeof uri !== "string" || !uri.startsWith("at://")) throw new BlueskyApiError("unavailable", res.status);
      return { uri };
    },

    async clientMetadata() {
      if (!opts.clientKey) return null;
      return {
        client_id: opts.clientId,
        client_name: new URL(opts.clientUri).host,
        client_uri: opts.clientUri,
        application_type: "web",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        redirect_uris: [opts.redirectUri],
        scope: BLUESKY_SCOPE,
        dpop_bound_access_tokens: true,
        token_endpoint_auth_method: "private_key_jwt",
        token_endpoint_auth_signing_alg: "ES256",
        jwks: { keys: [{ ...publicJwk(opts.clientKey), kid: await kid(), alg: "ES256", use: "sig" }] },
      };
    },
  };
}

/** ES256 の秘密鍵の JWK の JSON を読む。読めなければ null */
function parseEcPrivateKey(json: string): JWK | null {
  try {
    const jwk: unknown = JSON.parse(json);
    if (!isRecord(jwk)) return null;
    const { kty, crv, x, y, d } = jwk;
    if (kty !== "EC" || crv !== "P-256" || typeof d !== "string" || typeof x !== "string" || typeof y !== "string") return null;
    return { kty, crv, x, y, d };
  } catch {
    return null;
  }
}

/** `BLUESKY_CLIENT_KEY`（ES256 の秘密鍵の JWK の JSON）を読む。読めなければ null（中身はログに出さない）。 */
export function parseBlueskyClientKey(json: string | undefined): JWK | null {
  return json && json.trim() !== "" ? parseEcPrivateKey(json) : null;
}
