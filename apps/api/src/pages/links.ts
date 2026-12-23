import { linkedPageIdsInBody, resolveHome, type Backlink, type LinkImpact } from "@wiki/shared";
import { and, asc, eq, gt, inArray, isNotNull, isNull, ne, notInArray, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { pageLinks, pages, pageVersions } from "../db/schema";
import { descendantIds, loadTreeIndex } from "../publishing/hierarchy";

const backlinkColumns = { id: pages.id, title: pages.title, icon: pages.icon, visibility: pages.visibility };

const byTitle = (a: Backlink, b: Backlink) => a.title.localeCompare(b.title, "ja") || (a.id < b.id ? -1 : 1);

/** `pageId` にリンクしているページ（最新の版の本文から。ゴミ箱のページは除く）。 */
export async function listBacklinks(db: Db, wikiId: string, pageId: string): Promise<Backlink[]> {
  const rows = await db
    .select(backlinkColumns)
    .from(pageLinks)
    .innerJoin(pages, eq(pages.id, pageLinks.fromPageId))
    .where(and(eq(pageLinks.toPageId, pageId), ne(pageLinks.fromPageId, pageId), eq(pages.wikiId, wikiId), isNull(pages.deletedAt)));
  return rows.sort(byTitle);
}

/** 公開版の本文を一度に読むページの数。リンク元がとても多くても、本文をまとめてメモリに載せない */
const BODY_BATCH = 20;

/**
 * `pageId` を `to` にする（ゴミ箱に入れるのは `private` と同じ）と、いまの公開サイトでリンクが切れるリンク元。
 * - `page_links` は最新の版のリンクで、公開中の版とはずれることがあるので、公開版の本文で確かめる
 * - 数えるのは、いま公開中のページへのリンクだけ（限定公開のページへのリンクは、もともと文字だけで出ている）
 * - `descendants` なら配下もいっしょに変える。いっしょに非公開になるページは、リンク元に数えない。
 *   限定公開に狭めるときは、配下のページは URL を知る人に見え続けるので、リンク元に数える
 */
export async function linkImpact(
  db: Db,
  wiki: { id: string; home: unknown; origin: string },
  pageId: string,
  opts: { descendants: boolean; to: "private" | "unlisted" },
): Promise<LinkImpact> {
  const changing = [pageId, ...(opts.descendants ? descendantIds(await loadTreeIndex(db, wiki.id), pageId) : [])];
  const targets = new Set(
    (
      await db
        .select({ id: pages.id })
        .from(pages)
        .where(
          and(
            eq(pages.wikiId, wiki.id),
            inArray(pages.id, changing),
            eq(pages.visibility, "public"),
            isNotNull(pages.publishedVersionId),
            isNull(pages.deletedAt),
          ),
        )
    ).map((p) => p.id),
  );
  if (targets.size === 0) return { pages: [], home: false };
  const linksToTarget = (md: string, from?: string) => [...linkedPageIdsInBody(md, wiki.origin)].some((id) => id !== from && targets.has(id));

  const found: Backlink[] = [];
  // ページの id は英数字だけなので、そのまま正規表現に入れられる
  const mentions = `/p/(${[...targets].join("|")})`;
  for (let after = ""; ; ) {
    const rows = await db
      .select({ ...backlinkColumns, bodyMd: pageVersions.bodyMd })
      .from(pages)
      .innerJoin(pageVersions, eq(pageVersions.id, pages.publishedVersionId))
      .where(
        and(
          eq(pages.wikiId, wiki.id),
          isNull(pages.deletedAt),
          inArray(pages.visibility, ["public", "unlisted"]),
          opts.to === "private" ? notInArray(pages.id, changing) : undefined,
          gt(pages.id, after),
          sql`${pageVersions.bodyMd} ~ ${mentions}`,
        ),
      )
      .orderBy(asc(pages.id))
      .limit(BODY_BATCH);
    for (const { bodyMd, ...page } of rows) if (linksToTarget(bodyMd, page.id)) found.push(page);
    if (rows.length < BODY_BATCH) break;
    after = rows[rows.length - 1]!.id;
  }

  const { introMd, blocks } = resolveHome(wiki.home);
  // 自由記述は、配置を決めた wiki では、そのブロックを置いているときだけ公開サイトに出る
  const introShown = blocks === null || blocks.some((b) => b.kind === "intro");
  return { pages: found.sort(byTitle), home: introShown && linksToTarget(introMd) };
}
