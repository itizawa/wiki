import { z } from "zod";

/**
 * SNS 連携：wiki ごとに、その wiki の SNS アカウントをつなぐ（X と Bluesky。SNS ごとに1つずつ）。
 * つなぐのは wiki の管理者（とオーナー）。つないだアカウントへは、管理画面からポストできる。
 */

export const SNS_PROVIDERS = ["x", "bluesky"] as const;
export type SnsProvider = (typeof SNS_PROVIDERS)[number];

export const SNS_PROVIDER_LABELS: Record<SnsProvider, string> = { x: "X", bluesky: "Bluesky" };

/** つないである SNS アカウント。トークンは含めない。 */
export type SnsAccount = {
  /** `@` を除いたユーザー名（Bluesky ではハンドル。つないだ時点、または最後に確かめた時点のもの） */
  username: string;
  /** 表示名 */
  displayName: string;
  /** つないだ人の名前（無ければメールアドレス）。その時点の値 */
  connectedBy: string;
  connectedAt: string;
};

/** SNS ごとの連携の状態。 */
export type SnsProviderStatus = {
  /** この管理画面に、その SNS とつなぐためのサーバーの設定（X は `X_CLIENT_ID` など、Bluesky は `BLUESKY_CLIENT_KEY` など）があるか。無ければ連携できない */
  available: boolean;
  account: SnsAccount | null;
};

export type SnsStatus = Record<SnsProvider, SnsProviderStatus>;

/** X のプロフィールの URL。 */
export function xProfileUrl(username: string): string {
  return `https://x.com/${encodeURIComponent(username)}`;
}

/** X のポストの URL。 */
export function xPostUrl(username: string, postId: string): string {
  return `${xProfileUrl(username)}/status/${encodeURIComponent(postId)}`;
}

/** X の1ポストの上限（重みつきの長さ）。半角は1、全角（日本語など）は2と数えるので、日本語だけなら140文字。 */
export const X_POST_MAX_WEIGHT = 280;
/** URL は、長さにかかわらずこの長さとして数える（X が t.co の短い URL に置き換えるため）。 */
const X_URL_WEIGHT = 23;
const URL_PATTERN = /https?:\/\/[^\s　]+/g;

/** 1と数える文字の範囲（X の決まり。これ以外は2）。 */
function isLightCodePoint(cp: number): boolean {
  return cp <= 0x10ff || (cp >= 0x2000 && cp <= 0x200d) || (cp >= 0x2010 && cp <= 0x201f) || (cp >= 0x2032 && cp <= 0x2037);
}

/**
 * ポストの長さを X の数え方で数える（上限は `X_POST_MAX_WEIGHT`）。
 * 絵文字の合成（1つの絵文字を2と数える）までは追わず、符号位置ごとに数えるので、合成した絵文字は X より多めに出る。
 */
export function xPostWeight(text: string): number {
  let weight = 0;
  const rest = text.normalize("NFC").replace(URL_PATTERN, () => {
    weight += X_URL_WEIGHT;
    return "";
  });
  for (const ch of rest) weight += isLightCodePoint(ch.codePointAt(0)!) ? 1 : 2;
  return weight;
}

/** テスト投稿の文面。前後の空白は落とす。 */
export const snsTestPostInput = z.object({
  text: z
    .string()
    .trim()
    .min(1)
    .max(1000)
    .refine((v) => xPostWeight(v) <= X_POST_MAX_WEIGHT, { message: "text is too long for a post" }),
});
export type SnsTestPostInput = z.infer<typeof snsTestPostInput>;

/** ポストした結果。 */
export type SnsPostResult = { id: string; url: string };

/** SNS の認可のあと、管理画面に戻るときに URL に付ける結果（X は `?x=`、Bluesky は `?bluesky=`）。 */
export const SNS_CONNECT_RESULTS = ["connected", "denied", "expired", "forbidden", "failed"] as const;
export type SnsConnectResult = (typeof SNS_CONNECT_RESULTS)[number];
/** X の認可のあと、管理画面に戻るときに URL に付ける結果（`?x=`）。 */
export const X_CONNECT_RESULTS = SNS_CONNECT_RESULTS;
export type XConnectResult = SnsConnectResult;

// ---------------------------------------------------------------------------
// Bluesky
// ---------------------------------------------------------------------------

/** Bluesky のプロフィールの URL。 */
export function blueskyProfileUrl(handle: string): string {
  return `https://bsky.app/profile/${encodeURIComponent(handle)}`;
}

/** Bluesky のポストの URL。`uri` はポストの AT URI（`at://{did}/app.bsky.feed.post/{rkey}`）。 */
export function blueskyPostUrl(handle: string, uri: string): string {
  const rkey = uri.split("/").pop() ?? "";
  return `${blueskyProfileUrl(handle)}/post/${encodeURIComponent(rkey)}`;
}

/** Bluesky の1ポストの上限（書記素の数。絵文字や結合文字は、見た目の1文字を1と数える）。 */
export const BLUESKY_POST_MAX_GRAPHEMES = 300;

/** ポストの長さを Bluesky の数え方（書記素の数）で数える（上限は `BLUESKY_POST_MAX_GRAPHEMES`）。 */
export function blueskyPostLength(text: string): number {
  let count = 0;
  for (const _ of new Intl.Segmenter().segment(text.normalize("NFC"))) count += 1;
  return count;
}

/** Bluesky のテスト投稿の文面。前後の空白は落とす。 */
export const blueskyTestPostInput = z.object({
  text: z
    .string()
    .trim()
    .min(1)
    .max(3000)
    .refine((v) => blueskyPostLength(v) <= BLUESKY_POST_MAX_GRAPHEMES, { message: "text is too long for a post" }),
});

/** ハンドル（`example.bsky.social`。前の `@` は落とす）か、DID（`did:plc:…`・`did:web:…`）。 */
const HANDLE_PATTERN = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/;
const DID_PATTERN = /^did:(plc:[a-z2-7]{24}|web:[a-z0-9.-]+)$/;

/** Bluesky と連携を始めるときに入れる、つなぐアカウントのハンドル。 */
export const blueskyConnectInput = z.object({
  handle: z
    .string()
    .trim()
    .transform((v) => v.replace(/^@/, "").toLowerCase())
    .refine((v) => v.length <= 253 && (HANDLE_PATTERN.test(v) || DID_PATTERN.test(v)), { message: "enter a handle like example.bsky.social" }),
});
export type BlueskyConnectInput = z.infer<typeof blueskyConnectInput>;
