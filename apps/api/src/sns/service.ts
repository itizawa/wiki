import { SNS_PROVIDERS, type SnsAccount, type SnsPostResult, type SnsProvider, type SnsStatus } from "@wiki/shared";
import { and, eq } from "drizzle-orm";
import { type AuditActor, actorUserId, writeAudit } from "../audit/service";
import type { Db } from "../db/client";
import { wikiSnsAccounts } from "../db/schema";
import { HttpError } from "../errors";
import { decryptToken, encryptToken } from "../crypto/token";
import { SnsApiError, type SnsDriver, type SnsSession } from "./provider";

/**
 * wiki ごとの SNS 連携（X・Bluesky）。SNS ごとの違いは `SnsDriver`（`provider.ts`）が受け、ここは SNS によらない
 * 行の読み書き・トークンの暗号化と更新・監査ログ・エラーの直し方だけを持つ。
 */

type AccountRow = typeof wikiSnsAccounts.$inferSelect;
type Wiki = { id: string; name: string };

/** アクセストークンの期限がこれより近ければ、使う前に更新する */
const REFRESH_MARGIN_MS = 60_000;

const accountOf = (wikiId: string, provider: SnsProvider) => and(eq(wikiSnsAccounts.wikiId, wikiId), eq(wikiSnsAccounts.provider, provider));
/** トークンの暗号化に入れる、どの行のものかの印 */
const tokenContext = (wikiId: string, provider: SnsProvider) => `${wikiId}:${provider}`;

function toAccount(row: AccountRow): SnsAccount {
  return { username: row.username, displayName: row.displayName, connectedBy: row.connectedByLabel, connectedAt: row.connectedAt.toISOString() };
}

/** SNS ごとの連携の状態。`available` は、その SNS とつなぐサーバーの設定があるか。 */
export async function getSnsStatus(db: Db, wikiId: string, available: Record<SnsProvider, boolean>): Promise<SnsStatus> {
  const rows = await db.select().from(wikiSnsAccounts).where(eq(wikiSnsAccounts.wikiId, wikiId));
  const status = {} as SnsStatus;
  for (const provider of SNS_PROVIDERS) {
    const row = rows.find((r) => r.provider === provider);
    status[provider] = { available: available[provider], account: row ? toAccount(row) : null };
  }
  return status;
}

/** 連携し直しが要る（SNS がトークンを受け付けない・更新用のトークンが無い・復号できない）。 */
const reauthRequired = (provider: SnsProvider) => new HttpError(409, `${provider}_reauth_required`, `the ${provider} connection is no longer valid; connect again`);

/** SNS の失敗を、管理画面に返すエラーに直す。コードは `{SNS}_…`（`x_rejected`・`bluesky_rate_limited` など）。 */
export function snsHttpError(err: unknown): unknown {
  if (!(err instanceof SnsApiError)) return err;
  const p = err.provider;
  switch (err.kind) {
    case "unauthorized":
      return reauthRequired(p);
    case "forbidden":
      return new HttpError(422, `${p}_rejected`, `${p} rejected the request`, { detail: err.detail });
    case "rate_limited":
      return new HttpError(429, `${p}_rate_limited`, `${p} rate limit exceeded`);
    case "payment_required":
      return new HttpError(422, `${p}_payment_required`, `${p} requires payment; the developer app has no api credits left`);
    case "not_found":
      return new HttpError(422, `${p}_account_not_found`, `the ${p} account was not found`, { detail: err.detail });
    case "unavailable":
      return new HttpError(502, `${p}_unavailable`, `could not reach ${p}`);
  }
}

/** 行に暗号化して持つ値を、トークンの組に戻す。復号できない値があれば null（鍵を変えた・別の行の値）。 */
async function decryptSession(tokenKey: string, row: AccountRow): Promise<SnsSession | null> {
  const context = tokenContext(row.wikiId, row.provider);
  const open = async (value: string | null) => (value === null ? null : await decryptToken(tokenKey, value, context));
  const [accessToken, refreshToken, dpopKey] = await Promise.all([open(row.accessTokenEnc), open(row.refreshTokenEnc), open(row.dpopKeyEnc)]);
  if (!accessToken || (row.refreshTokenEnc && !refreshToken) || (row.dpopKeyEnc && !dpopKey)) return null;
  return { accessToken, refreshToken, expiresAt: row.expiresAt, scopes: row.scopes, serviceUrl: row.serviceUrl, authServer: row.authServer, dpopKey };
}

/**
 * 認可の画面から戻ってきたもので、アカウントをつなぐ。すでにつないであれば、新しいアカウントとトークンで置き換える（連携し直し）。
 * SNS への問い合わせ（コードの交換・アカウントの確認）を済ませてから、行と監査ログを同じトランザクションで書く。
 */
export async function connectSns<G>(db: Db, driver: SnsDriver<G>, wiki: Wiki, actor: AuditActor, grant: G): Promise<SnsAccount> {
  const { provider, tokenKey } = driver;
  const { account, session } = await driver.completeConnect(grant);
  const context = tokenContext(wiki.id, provider);
  const seal = (value: string | null) => (value === null ? null : encryptToken(tokenKey, value, context));
  const values = {
    externalId: account.externalId,
    username: account.username,
    displayName: account.displayName,
    accessTokenEnc: await encryptToken(tokenKey, session.accessToken, context),
    refreshTokenEnc: await seal(session.refreshToken),
    expiresAt: session.expiresAt,
    scopes: session.scopes,
    serviceUrl: session.serviceUrl,
    authServer: session.authServer,
    dpopKeyEnc: await seal(session.dpopKey),
    connectedBy: actorUserId(actor),
    connectedByLabel: actor.label,
  };
  return db.transaction(async (tx) => {
    const now = new Date();
    const [row] = await tx
      .insert(wikiSnsAccounts)
      .values({ wikiId: wiki.id, provider, ...values })
      .onConflictDoUpdate({ target: [wikiSnsAccounts.wikiId, wikiSnsAccounts.provider], set: { ...values, connectedAt: now, updatedAt: now } })
      .returning();
    await writeAudit(tx, {
      wikiId: wiki.id,
      actor,
      action: "sns_connect",
      target: { type: "wiki", id: wiki.id, label: wiki.name },
      detail: { provider, username: account.username },
    });
    return toAccount(row!);
  });
}

/**
 * 連携を外す。行を消し、監査ログに残す。SNS の側のトークンも無効にするが、SNS に届かなくても解除は済ませる
 * （行が無ければこの wiki からはポストできない。SNS の側の許可は、SNS の設定からも外せる）。
 * `driver` が null（その SNS とつなぐ設定を外した環境）でも、行は消せる。
 */
export async function disconnectSns(db: Db, provider: SnsProvider, driver: SnsDriver<unknown> | null, wiki: Wiki, actor: AuditActor): Promise<void> {
  const removed = await db.transaction(async (tx) => {
    const [row] = await tx.delete(wikiSnsAccounts).where(accountOf(wiki.id, provider)).returning();
    if (!row) return null;
    await writeAudit(tx, {
      wikiId: wiki.id,
      actor,
      action: "sns_disconnect",
      target: { type: "wiki", id: wiki.id, label: wiki.name },
      detail: { provider, username: row.username },
    });
    return row;
  });
  if (!removed || !driver) return;
  try {
    const session = await decryptSession(driver.tokenKey, removed);
    if (session) await driver.revoke(session);
  } catch (err) {
    if (!(err instanceof SnsApiError)) throw err;
    console.warn(`${provider} token revoke failed: ${err.kind}`);
  }
}

/**
 * いま使えるトークンを返す。期限が近ければ、更新用のトークンで取り直して保存する。
 * 更新用のトークンは1回きりのもの（X・Bluesky とも）で、使うと新しいものに置き換わる。2つのリクエストが同時に更新すると
 * 片方が古いトークンを使って連携が切れるので、行をロックしたまま SNS に問い合わせ、新しいトークンを同じトランザクションで保存する。
 */
async function freshSession(db: Db, driver: SnsDriver<unknown>, wikiId: string, now: Date): Promise<{ session: SnsSession; row: AccountRow }> {
  const { provider, tokenKey } = driver;
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(wikiSnsAccounts).where(accountOf(wikiId, provider)).for("update");
    if (!row) throw new HttpError(409, "sns_not_connected", `no ${provider} account is connected to this wiki`, { provider });
    const session = await decryptSession(tokenKey, row);
    if (!session) throw reauthRequired(provider);
    if (row.expiresAt.getTime() - now.getTime() > REFRESH_MARGIN_MS) return { session, row };
    if (!session.refreshToken) throw reauthRequired(provider);
    const next = await driver.refresh(session);
    const context = tokenContext(wikiId, provider);
    await tx
      .update(wikiSnsAccounts)
      .set({
        accessTokenEnc: await encryptToken(tokenKey, next.accessToken, context),
        // 新しい更新用のトークンが返らなかったら、いまのものを持ち続ける
        ...(next.refreshToken && { refreshTokenEnc: await encryptToken(tokenKey, next.refreshToken, context) }),
        expiresAt: next.expiresAt,
        scopes: next.scopes,
        updatedAt: now,
      })
      .where(eq(wikiSnsAccounts.id, row.id));
    return { session: { ...next, refreshToken: next.refreshToken ?? session.refreshToken }, row };
  });
}

/**
 * wiki につないだ SNS のアカウントでポストする。記事の公開のお知らせなど、あとから足す機能もここを通す。
 * 失敗は `HttpError`（連携し直しが要る・SNS が受け付けない・回数の上限・SNS に届かない）で投げる。
 */
export async function postAsWiki(db: Db, driver: SnsDriver<unknown>, wikiId: string, text: string, now = new Date()): Promise<SnsPostResult & { username: string }> {
  try {
    const { session, row } = await freshSession(db, driver, wikiId, now);
    const { id, url } = await driver.createPost(session, row, text);
    return { id, url, username: row.username };
  } catch (err) {
    // 原因の切り分け用。種類とステータスだけを残す（トークンも本文も残さない）
    if (err instanceof SnsApiError) console.warn(`${err.provider} post failed: ${err.kind}${err.status ? ` (${err.status})` : ""}`);
    throw snsHttpError(err);
  }
}

/** 管理画面からのテスト投稿。ポストできたら監査ログに残す（文面は残さない）。 */
export async function testPostSns(db: Db, driver: SnsDriver<unknown>, wiki: Wiki, actor: AuditActor, text: string): Promise<SnsPostResult> {
  const { id, url, username } = await postAsWiki(db, driver, wiki.id, text);
  await writeAudit(db, {
    wikiId: wiki.id,
    actor,
    action: "sns_test_post",
    target: { type: "wiki", id: wiki.id, label: wiki.name },
    detail: { provider: driver.provider, username, postId: id },
  });
  return { id, url };
}
