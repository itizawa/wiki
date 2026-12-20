import { blueskyPostUrl } from "@wiki/shared";
import { BlueskyApiError, type BlueskyClient } from "./bluesky-client";
import type { SnsDriver, SnsSession } from "./provider";

/**
 * Bluesky の認可の画面から戻ってきたときに受け取るもの。認可コードと、始めたときに決めたもの
 * （PKCE の値・認可サーバー・入れたハンドルの DID と PDS・DPoP の鍵）。
 */
export type BlueskyGrant = { code: string; codeVerifier: string; issuer: string; did: string; pdsUrl: string; dpopKey: string };

/** Bluesky の実装を、SNS の共通の口（`SnsDriver`）に載せる。 */
export function blueskyDriver(client: BlueskyClient, tokenKey: string): SnsDriver<BlueskyGrant> {
  const required = (value: string | null): string => {
    // Bluesky の行には、PDS・認可サーバー・DPoP の鍵が必ずある。無ければ連携し直す
    if (!value) throw new BlueskyApiError("unauthorized", null);
    return value;
  };

  return {
    provider: "bluesky",
    tokenKey,
    async completeConnect(grant) {
      const tokens = await client.exchangeCode({ issuer: grant.issuer, code: grant.code, codeVerifier: grant.codeVerifier, dpopKey: grant.dpopKey });
      let pdsUrl = grant.pdsUrl;
      if (tokens.sub !== grant.did) {
        // 認可の画面で、入れたハンドルとは別のアカウントでログインした。そのアカウントの認可サーバーが、
        // トークンを出したところと同じであることを確かめてから使う（ほかのサーバーが別人のトークンを名乗れないように）
        const other = await client.resolveIdentity(tokens.sub);
        if ((await client.authServerOf(other.pdsUrl)) !== grant.issuer) throw new BlueskyApiError("forbidden", null, "the account is not served by this authorization server");
        pdsUrl = other.pdsUrl;
      }
      const profile = await client.profile(tokens.sub);
      const session: SnsSession = {
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        expiresAt: tokens.expiresAt,
        scopes: tokens.scopes,
        serviceUrl: pdsUrl,
        authServer: grant.issuer,
        dpopKey: grant.dpopKey,
      };
      return { account: { externalId: tokens.sub, username: profile.handle, displayName: profile.displayName }, session };
    },
    async refresh(session) {
      const tokens = await client.refresh({ issuer: required(session.authServer), refreshToken: required(session.refreshToken), dpopKey: required(session.dpopKey) });
      return { ...session, accessToken: tokens.accessToken, refreshToken: tokens.refreshToken, expiresAt: tokens.expiresAt, scopes: tokens.scopes };
    },
    async createPost(session, account, text) {
      const { uri } = await client.createPost({
        pdsUrl: required(session.serviceUrl),
        accessToken: session.accessToken,
        dpopKey: required(session.dpopKey),
        did: account.externalId,
        text,
      });
      return { id: uri, url: blueskyPostUrl(account.username, uri) };
    },
    async revoke(session) {
      if (!session.authServer || !session.dpopKey) return;
      await client.revoke({ issuer: session.authServer, token: session.refreshToken ?? session.accessToken, dpopKey: session.dpopKey });
    },
  };
}
