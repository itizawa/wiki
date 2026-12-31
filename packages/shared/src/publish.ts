import { z } from "zod";
import { resolveHome, type WikiHome } from "./home";
import type { LinkCardData } from "./linkCard";
import { resolveTheme, type WikiTheme } from "./theme";

/** 公開操作で選べる公開範囲（private は「非公開化」で扱う）。 */
export const publishVisibilitySchema = z.enum(["public", "unlisted"]);
export type PublishVisibility = z.infer<typeof publishVisibilitySchema>;

export const publishPageInput = z.object({
  versionId: z.string().uuid(),
  visibility: publishVisibilitySchema,
  /** 配下の公開中のページも同じ公開範囲にする（まだ公開していないページは飛ばす） */
  applyToDescendants: z.boolean().default(false),
});
export type PublishPageInput = z.input<typeof publishPageInput>;

/** 「新しい編集を自動で公開する」の切り替え（ページごと） */
export const setAutoPublishInput = z.object({ enabled: z.boolean() });
export type SetAutoPublishInput = z.infer<typeof setAutoPublishInput>;

/** 非公開化。本文は省略できる。 */
export const unpublishPageInput = z.object({
  /** 配下の公開中・限定公開中のページもまとめて非公開にする */
  applyToDescendants: z.boolean().default(false),
});
export type UnpublishPageInput = z.input<typeof unpublishPageInput>;

const runAt = z
  .string()
  .datetime({ offset: true })
  .transform((s) => new Date(s));

/** 予約。publish_page は予約時点の版を固定する（予約後の編集は含めない）。 */
export const scheduleActionInput = z.discriminatedUnion("actionType", [
  z.object({
    actionType: z.literal("publish_page"),
    pageId: z.string().min(1),
    versionId: z.string().uuid(),
    targetVisibility: publishVisibilitySchema.default("public"),
    runAt,
    batchId: z.string().uuid().optional(),
  }),
  z.object({
    actionType: z.literal("unpublish_page"),
    pageId: z.string().min(1),
    runAt,
    batchId: z.string().uuid().optional(),
  }),
]);
export type ScheduleActionInput = z.infer<typeof scheduleActionInput>;

export const rescheduleInput = z.object({ runAt });

export type ScheduledActionStatus = "scheduled" | "running" | "done" | "failed" | "canceled";

export type ScheduledAction = {
  id: string;
  actionType: "publish_page" | "unpublish_page" | "merge_branch";
  pageId: string | null;
  pageTitle: string | null;
  versionId: string | null;
  targetVisibility: PublishVisibility | null;
  branchName: string | null;
  batchId: string | null;
  runAt: string;
  status: ScheduledActionStatus;
  attempts: number;
  lastError: string | null;
  createdAt: string;
  executedAt: string | null;
  /** 予約後にページが編集された（予約内容には反映されない） */
  editedAfterSchedule: boolean;
};

// ---------------------------------------------------------------------------
// 公開ビルド用マニフェスト（/export/public）
// ---------------------------------------------------------------------------

/** 公開サイトに出すタグ（「公開する」にしたものだけ） */
export type ManifestTag = { id: string; name: string };

export type ManifestPage = {
  id: string;
  path: string;
  title: string;
  /** アイコン（絵文字1つ）。付けていなければ null */
  icon: string | null;
  /** カバー画像のパス（`/images/{name}` か `/covers/{key}.svg`）。付けていなければ null。OGP の画像にも使える */
  cover: string | null;
  bodyMd: string;
  firstPublishedAt: string;
  /** 公開版の作成日時（改訂日） */
  revisedAt: string;
  monetization: Record<string, unknown> | null;
  /**
   * 付いているタグのうち、「公開する」にしたもの（名前順）。公開しないタグは、名前も ID も入れない。
   * 古い API のマニフェストには無い。無ければ空とみなす
   */
  tags?: ManifestTag[];
};

/** 限定公開ページ。id は出さない（URLを知る人だけが到達できるようにする）。タグも入れない。 */
export type ManifestUnlistedPage = {
  key: string;
  path: string;
  title: string;
  icon: string | null;
  cover: string | null;
  bodyMd: string;
  revisedAt: string;
};

export type ManifestTreeNode = {
  nodeId: string;
  pageId: string;
  parentNodeId: string | null;
  position: string;
};

export type ManifestTree = {
  key: string;
  isPrimary: boolean;
  nodes: ManifestTreeNode[];
};

/** 1つの wiki の公開内容。公開サイトでは wiki ごとのディレクトリに出力する。 */
export type WikiManifest = {
  /** サブドメイン（`{key}.{baseDomain}`） */
  key: string;
  /** 公開サイトの名前 */
  name: string;
  /** 公開サイトの見た目（既定で埋めたもの）。ビルドのときに CSS 変数・ロゴ・ファビコンとして出す */
  theme: WikiTheme;
  /** 公開サイトのトップの設定（既定で埋めたもの）。自由記述は新着記事の上に出す */
  home: WikiHome;
  /** Google Analytics（GA4）の測定 ID。null なら Google タグを出さない */
  gaMeasurementId: string | null;
  /** Google サーチコンソールの確認用の値。null なら確認用の meta を出さない */
  searchConsoleVerification: string | null;
  /** Google AdSense のパブリッシャー ID（`ca-pub-XXXX`）。null なら AdSense のタグと ads.txt を出さない */
  adsensePublisherId: string | null;
  /**
   * この wiki の公開内容のハッシュ。公開サイトの出力に出るものだけから作る（apps/api/src/publishing/manifest.ts）。
   * 前のビルドと同じなら、この wiki の出力は変わらない
   */
  contentHash: string;
  pages: ManifestPage[];
  unlisted: ManifestUnlistedPage[];
  trees: ManifestTree[];
  /**
   * 本文の「URL だけの段落」（リンクカードにする外部 URL）の OGP。API が取って保存した値（link_previews）で、ビルドは外へ取りにいかない。
   * 取れていない URL は含めない（その URL は、ふつうのリンクで出す）。contentHash には入れない
   */
  linkPreviews?: Record<string, LinkCardData>;
  /** 公開後に削除された記事の id（410） */
  gone: string[];
};

export type PublicManifest = {
  generatedAt: string;
  /** 全 wiki の key と、wiki ごとの contentHash から作ったハッシュ。変わらなければビルドを省略できる */
  contentHash: string;
  /** アーカイブ中の wiki は含めない */
  wikis: WikiManifest[];
};

/** 無ければ null にする文字列。null にできる項目は、その項目がまだ無い古い API のマニフェストからもビルドできるようにする */
const textOrNull = z.string().nullable().default(null);

const manifestPageSchema = z.object({
  id: z.string(),
  path: z.string(),
  title: z.string(),
  icon: textOrNull,
  cover: textOrNull,
  bodyMd: z.string(),
  firstPublishedAt: z.string(),
  revisedAt: z.string(),
  monetization: z.record(z.string(), z.unknown()).nullable().default(null),
  tags: z.array(z.object({ id: z.string(), name: z.string() })).optional(),
});

const manifestUnlistedPageSchema = z.object({
  key: z.string(),
  path: z.string(),
  title: z.string(),
  icon: textOrNull,
  cover: textOrNull,
  bodyMd: z.string(),
  revisedAt: z.string(),
});

const manifestTreeSchema = z.object({
  key: z.string(),
  isPrimary: z.boolean(),
  nodes: z.array(z.object({ nodeId: z.string(), pageId: z.string(), parentNodeId: z.string().nullable(), position: z.string() })),
});

const wikiManifestSchema = z.object({
  key: z.string(),
  name: z.string(),
  // テーマとトップの設定は、項目ごとに既定へ戻しながら読む決まりがあるので、それに任せる（ここでビルドを止めない）
  theme: z.unknown().optional().transform(resolveTheme),
  home: z.unknown().optional().transform(resolveHome),
  gaMeasurementId: textOrNull,
  searchConsoleVerification: textOrNull,
  adsensePublisherId: textOrNull,
  // 古い API のマニフェストには無い（公開サイトのビルドは使わない）
  contentHash: z.string().default(""),
  pages: z.array(manifestPageSchema),
  unlisted: z.array(manifestUnlistedPageSchema),
  trees: z.array(manifestTreeSchema),
  linkPreviews: z.record(z.string(), z.object({ title: z.string(), description: textOrNull, siteName: textOrNull })).optional(),
  gone: z.array(z.string()),
});

/** 公開サイトのビルドが、読んだマニフェストを使う前に確かめる。知らない項目は捨てる */
export const publicManifestSchema: z.ZodType<PublicManifest> = z.object({
  generatedAt: z.string(),
  contentHash: z.string(),
  wikis: z.array(wikiManifestSchema),
});
