import type { SnsPostResult, SnsProvider } from "@wiki/shared";

/**
 * SNS ごとの違い（認証・投稿・エラーの形）を受ける共通の口。`service.ts` はこの口だけを使い、SNS ごとの実装
 * （`x.ts`・`bluesky.ts`）がこれを満たす。SNS を足すときは、実装を1つ足し、`routes/sns.ts` に経路を足す。
 */

/**
 * SNS が断った理由。
 * unauthorized：トークンが無効（連携し直しが要る）／forbidden：権限が無い・ポストの内容を SNS が受け付けない／
 * rate_limited：回数の上限／payment_required：SNS の API の利用残高が足りない（X の 402）／
 * not_found：つなごうとしたアカウントが見つからない（Bluesky のハンドル）／unavailable：SNS に届かない・SNS の側の障害
 */
export type SnsErrorKind = "unauthorized" | "forbidden" | "rate_limited" | "payment_required" | "not_found" | "unavailable";

/** SNS の API の失敗。トークンや応答の本文は持たない（detail は SNS が返した短い説明だけ）。 */
export class SnsApiError extends Error {
  constructor(
    readonly provider: SnsProvider,
    readonly kind: SnsErrorKind,
    readonly status: number | null,
    readonly detail: string | null = null,
  ) {
    super(`${provider} api failed: ${kind}${status ? ` (${status})` : ""}`);
    this.name = "SnsApiError";
  }
}

/**
 * DB に暗号化して持つ、つないだアカウントのトークンと、使うのに要るもの。
 * `serviceUrl`・`authServer`・`dpopKey` は Bluesky だけが使う（X では null）。
 */
export type SnsSession = {
  accessToken: string;
  /** 更新用のトークン。無ければ、期限が来たら連携し直す */
  refreshToken: string | null;
  /** アクセストークンの期限 */
  expiresAt: Date;
  scopes: string;
  /** ポストを送る先（Bluesky の PDS の URL） */
  serviceUrl: string | null;
  /** トークンを出した認可サーバー（Bluesky の issuer） */
  authServer: string | null;
  /** トークンを結びつけた DPoP の秘密鍵（JWK の JSON） */
  dpopKey: string | null;
};

/** 認可を終えて分かった、つないだアカウント。 */
export type SnsConnectedAccount = {
  /** SNS の側のアカウント ID（X のユーザー ID、Bluesky の DID）。ユーザー名が変わっても同じ */
  externalId: string;
  username: string;
  displayName: string;
};

/** SNS ごとの実装。`G` は、認可の画面から戻ってきたときに受け取るもの（SNS ごとに違う）。 */
export type SnsDriver<G> = {
  readonly provider: SnsProvider;
  /** トークンを暗号化する鍵（`SNS_TOKEN_KEY`） */
  readonly tokenKey: string;
  /** 認可コードを交換して、つないだアカウントとトークンを返す */
  completeConnect(grant: G): Promise<{ account: SnsConnectedAccount; session: SnsSession }>;
  /** 更新用のトークンで、新しいトークンをもらう（更新用のトークンが置き換わることがある） */
  refresh(session: SnsSession): Promise<SnsSession>;
  /** つないだアカウントでポストする */
  createPost(session: SnsSession, account: { externalId: string; username: string }, text: string): Promise<SnsPostResult>;
  /** トークンを無効にする（連携の解除） */
  revoke(session: SnsSession): Promise<void>;
};
