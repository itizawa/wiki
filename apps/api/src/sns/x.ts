import { xPostUrl } from "@wiki/shared";
import type { SnsDriver, SnsSession } from "./provider";
import type { XClient, XTokens } from "./x-client";

/** X の認可の画面から戻ってきたときに受け取るもの（認可コードと、始めたときの PKCE の値）。 */
export type XGrant = { code: string; codeVerifier: string };

const toSession = (tokens: XTokens): SnsSession => ({ ...tokens, serviceUrl: null, authServer: null, dpopKey: null });

/** X の実装を、SNS の共通の口（`SnsDriver`）に載せる。 */
export function xDriver(client: XClient, tokenKey: string): SnsDriver<XGrant> {
  return {
    provider: "x",
    tokenKey,
    async completeConnect(grant) {
      const tokens = await client.exchangeCode(grant);
      const user = await client.me(tokens.accessToken);
      return { account: { externalId: user.id, username: user.username, displayName: user.name }, session: toSession(tokens) };
    },
    async refresh(session) {
      if (!session.refreshToken) throw new Error("no refresh token");
      return toSession(await client.refresh(session.refreshToken));
    },
    async createPost(session, account, text) {
      const { id } = await client.createPost(session.accessToken, text);
      return { id, url: xPostUrl(account.username, id) };
    },
    async revoke(session) {
      // 更新用のトークンを無効にすると、同じ許可で出たアクセストークンも使えなくなる
      await client.revoke(session.refreshToken ?? session.accessToken);
    },
  };
}
