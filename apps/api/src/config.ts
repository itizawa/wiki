import { isRecord } from "@wiki/shared";
import type { JWK } from "jose";
import { BLUESKY_SCOPE, parseBlueskyClientKey } from "./sns/bluesky-client";

/** Google のサービスアカウントの鍵のうち、使うものだけ */
export type GoogleServiceAccount = { clientEmail: string; privateKey: string };

export type AppConfig = {
  /** セッションCookieの署名鍵（32文字以上） */
  sessionSecret: string;
  /** 管理画面のオリジン。ログイン後のリダイレクト先とCSRF検査に使う */
  adminOrigin: string;
  /** Google OAuthのコールバックURL（例: https://admin.example.com/api/auth/google/callback） */
  googleRedirectUri: string;
  google: { clientId: string; clientSecret: string } | null;
  /** ローカル開発専用。Googleを経由せず、このメールのユーザーをオーナーとして作ってログインできる（production では無視） */
  devLoginEmail?: string;
  secureCookies: boolean;
  /** 公開サイトのドメインの共通部分。wiki は `{key}.{siteBaseDomain}` で公開する */
  siteBaseDomain: string;
  /** /export/public 用のトークン（公開サイトのビルドだけが持つ）。未設定なら、その経路は無効 */
  exportToken?: string;
  /** /internal/* 用のトークン（Cron のワーカーだけが持つ）。未設定なら、その経路は無効 */
  cronToken?: string;
  /**
   * 「アクセス解析」が Google Analytics とサーチコンソールの数字を読むためのサービスアカウント。
   * null：未設定（この機能は無効）。"invalid"：登録してあるが、鍵の JSON として読めない
   */
  googleServiceAccount: GoogleServiceAccount | "invalid" | null;
  /**
   * 「コスト」が Neon の使用量を読むための API キーと組織 ID（`NEON_API_KEY`・`NEON_ORG_ID`）。
   * 2つがそろっていなければ null（この機能は無効）
   */
  neon: { apiKey: string; orgId: string } | null;
  /**
   * SNS 連携の X の開発者アプリ（OAuth 2.0 のクライアント）と、トークンを暗号化して DB に持つための鍵。
   * 3つ（`X_CLIENT_ID`・`X_CLIENT_SECRET`・`SNS_TOKEN_KEY`）がそろっていなければ null（X 連携は無効）
   */
  x: { clientId: string; clientSecret: string; redirectUri: string; tokenKey: string } | null;
  /**
   * SNS 連携の Bluesky（atproto の OAuth のクライアント）。トークンは X と同じ `SNS_TOKEN_KEY` で暗号化して持つ。
   * - https の管理画面：confidential client。秘密鍵（`BLUESKY_CLIENT_KEY`。ES256 の JWK）がいる。client_id は client metadata の URL
   * - 手元（http://localhost・127.0.0.1）：atproto の loopback client（public。鍵は要らない）。戻り先は 127.0.0.1 に決まっている
   * `SNS_TOKEN_KEY` が無い（短い）か、https で鍵が無い（読めない）なら null（Bluesky 連携は無効）
   */
  bluesky: { clientId: string; redirectUri: string; clientKey: JWK | null; clientUri: string; tokenKey: string } | null;
  /**
   * 「全体の管理」の Routine のトークンを暗号化して DB に持つための鍵（`ROUTINE_TOKEN_KEY`。32文字以上）。
   * `SNS_TOKEN_KEY` とは別にする。無い（短い）なら null で、Routine の登録・呼び出しは使えない
   */
  routineTokenKey: string | null;
  /**
   * 「全体の管理」の Google 連携（Search Console・GA4 を OAuth で読む）。ログインと同じ OAuth クライアント
   * （`GOOGLE_CLIENT_ID`・`GOOGLE_CLIENT_SECRET`）と、更新用のトークンを暗号化する鍵（`GOOGLE_DATA_TOKEN_KEY`。32文字以上。
   * ほかの鍵とは別の値）がそろっていなければ null（この機能は無効）
   */
  googleData: { clientId: string; clientSecret: string; redirectUri: string; tokenKey: string } | null;
};

/**
 * `GOOGLE_SERVICE_ACCOUNT_JSON`（Google Cloud でダウンロードした鍵の JSON そのまま）を読む。
 * 読めなくても投げない（設定はリクエストのたびに読むので、ここで投げると、ほかの画面まで止まる）。中身はログに出さない。
 */
export function parseServiceAccount(json: string | undefined): AppConfig["googleServiceAccount"] {
  if (!json || json.trim() === "") return null;
  try {
    const key: unknown = JSON.parse(json);
    if (!isRecord(key)) return "invalid";
    if (typeof key.client_email !== "string" || !key.client_email.includes("@")) return "invalid";
    if (typeof key.private_key !== "string" || !key.private_key.includes("PRIVATE KEY")) return "invalid";
    return { clientEmail: key.client_email, privateKey: key.private_key };
  } catch {
    return "invalid";
  }
}

/** `SNS_TOKEN_KEY` の長さの下限。短いものは鍵として使わない（X 連携は無効になる） */
export const SNS_TOKEN_KEY_MIN = 32;
/** `ROUTINE_TOKEN_KEY` の長さの下限 */
export const ROUTINE_TOKEN_KEY_MIN = 32;
/** `GOOGLE_DATA_TOKEN_KEY` の長さの下限 */
export const GOOGLE_DATA_TOKEN_KEY_MIN = 32;

/** 手元の開発の管理画面（http の localhost・127.0.0.1）か。Bluesky は loopback client としてつなぐ */
function loopbackPort(origin: string): string | null {
  try {
    const url = new URL(origin);
    if (url.protocol !== "http:" || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) return null;
    return url.port || "80";
  } catch {
    return null;
  }
}

function blueskyConfig(env: Record<string, string | undefined>, adminOrigin: string): AppConfig["bluesky"] {
  const tokenKey = env.SNS_TOKEN_KEY;
  if (!tokenKey || tokenKey.length < SNS_TOKEN_KEY_MIN) return null;
  const port = loopbackPort(adminOrigin);
  if (port) {
    // loopback client：client_id は `http://localhost` に戻り先と権限を付けたもの。戻り先は localhost ではなく 127.0.0.1 と決まっている
    // （ブラウザの Cookie は localhost のものなので、戻ってきたら管理画面のオリジンへ移し直す。`routes/sns.ts`）
    const redirectUri = `http://127.0.0.1:${port}/api/auth/bluesky/loopback-callback`;
    const clientId = `http://localhost?${new URLSearchParams({ redirect_uri: redirectUri, scope: BLUESKY_SCOPE }).toString()}`;
    return { clientId, redirectUri, clientKey: null, clientUri: adminOrigin, tokenKey };
  }
  const clientKey = parseBlueskyClientKey(env.BLUESKY_CLIENT_KEY);
  if (!clientKey) return null;
  return {
    clientId: `${adminOrigin}/api/auth/bluesky/client-metadata.json`,
    redirectUri: `${adminOrigin}/api/auth/bluesky/callback`,
    clientKey,
    clientUri: adminOrigin,
    tokenKey,
  };
}

export function loadConfig(env: Record<string, string | undefined>): AppConfig {
  const required = (key: string) => {
    const v = env[key];
    if (!v) throw new Error(`${key} is required`);
    return v;
  };
  const sessionSecret = required("SESSION_SECRET");
  if (sessionSecret.length < 32) throw new Error("SESSION_SECRET must be at least 32 characters");
  const isProduction = env.NODE_ENV === "production";
  const adminOrigin = env.ADMIN_ORIGIN ?? "http://localhost:5173";
  return {
    sessionSecret,
    adminOrigin,
    googleRedirectUri: env.GOOGLE_REDIRECT_URI ?? `${adminOrigin}/api/auth/google/callback`,
    google:
      env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
        ? { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET }
        : null,
    devLoginEmail: isProduction ? undefined : env.DEV_LOGIN_EMAIL?.toLowerCase(),
    secureCookies: isProduction || adminOrigin.startsWith("https://"),
    siteBaseDomain: env.SITE_BASE_DOMAIN ?? "localhost:4321",
    exportToken: env.EXPORT_TOKEN || undefined,
    cronToken: env.CRON_TOKEN || undefined,
    googleServiceAccount: parseServiceAccount(env.GOOGLE_SERVICE_ACCOUNT_JSON),
    neon: env.NEON_API_KEY?.trim() && env.NEON_ORG_ID?.trim() ? { apiKey: env.NEON_API_KEY.trim(), orgId: env.NEON_ORG_ID.trim() } : null,
    x:
      env.X_CLIENT_ID && env.X_CLIENT_SECRET && env.SNS_TOKEN_KEY && env.SNS_TOKEN_KEY.length >= SNS_TOKEN_KEY_MIN
        ? {
            clientId: env.X_CLIENT_ID,
            clientSecret: env.X_CLIENT_SECRET,
            redirectUri: env.X_REDIRECT_URI ?? `${adminOrigin}/api/auth/x/callback`,
            tokenKey: env.SNS_TOKEN_KEY,
          }
        : null,
    bluesky: blueskyConfig(env, adminOrigin),
    routineTokenKey: env.ROUTINE_TOKEN_KEY && env.ROUTINE_TOKEN_KEY.length >= ROUTINE_TOKEN_KEY_MIN ? env.ROUTINE_TOKEN_KEY : null,
    googleData:
      env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.GOOGLE_DATA_TOKEN_KEY && env.GOOGLE_DATA_TOKEN_KEY.length >= GOOGLE_DATA_TOKEN_KEY_MIN
        ? {
            clientId: env.GOOGLE_CLIENT_ID,
            clientSecret: env.GOOGLE_CLIENT_SECRET,
            redirectUri: env.GOOGLE_DATA_REDIRECT_URI ?? `${adminOrigin}/api/auth/google-data/callback`,
            tokenKey: env.GOOGLE_DATA_TOKEN_KEY,
          }
        : null,
  };
}
