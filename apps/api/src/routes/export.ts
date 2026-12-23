import type { ExportPageList } from "@wiki/shared";
import { and, asc, count, eq, gt, isNull } from "drizzle-orm";
import { Hono } from "hono";
import { auditActor, writeAudit } from "../audit/service";
import { pages, pageVersions, treeNodes, trees } from "../db/schema";
import type { AppEnv } from "../env";
import { HttpError } from "../errors";
import { tagsForPages } from "../tags/service";
import { requireWikiAdmin } from "./wikis";

/** 1回に返すページの数。本文ごと返すので、一覧（`GET /pages`）より少なくする */
const EXPORT_LIMIT_DEFAULT = 20;
const EXPORT_LIMIT_MAX = 50;

/** `limit` を 1〜50 に丸める。数でなければ既定の件数にする。 */
function clampExportLimit(value: string | undefined): number {
  const n = Number.parseInt(value ?? "", 10);
  return Number.isNaN(n) ? EXPORT_LIMIT_DEFAULT : Math.min(Math.max(n, 1), EXPORT_LIMIT_MAX);
}

/**
 * /admin/w/{key}/export：wiki 全体の書き出し（管理者だけ）。ZIP は管理画面が組み立てる。
 * 公開サイトのビルドが読む `/export/public`（`internal.ts`）とは別のもの。
 */
export const wikiExportRoutes = new Hono<AppEnv>()
  /**
   * ページの本文を、ID の順に続きから取る。`cursor` は最後に返したページの ID
   * （更新日時の順にすると、書き出しの途中で保存されたページが重なったり抜けたりする）。
   * 監査ログには、始めたとき（`cursor` なし）だけ残す。
   */
  .get("/pages", requireWikiAdmin, async (c) => {
    const { db } = c.get("deps");
    const wiki = c.get("wiki");
    const limit = clampExportLimit(c.req.query("limit"));
    const cursor = c.req.query("cursor") || null;
    if (cursor && !/^[0-9a-z]{10}$/.test(cursor)) throw new HttpError(400, "invalid_cursor", "the cursor is not valid; start the export again");

    const live = and(eq(pages.wikiId, wiki.id), isNull(pages.deletedAt));
    const [[counted], rows] = await Promise.all([
      db.select({ total: count() }).from(pages).where(live),
      db
        .select({ page: pages, bodyMd: pageVersions.bodyMd, parentPageId: treeNodes.parentNodeId, position: treeNodes.position })
        .from(pages)
        .innerJoin(pageVersions, eq(pageVersions.id, pages.headVersionId))
        .innerJoin(trees, and(eq(trees.wikiId, pages.wikiId), eq(trees.isPrimary, true)))
        .leftJoin(treeNodes, and(eq(treeNodes.treeId, trees.id), eq(treeNodes.pageId, pages.id)))
        .where(and(live, cursor ? gt(pages.id, cursor) : undefined))
        .orderBy(asc(pages.id))
        .limit(limit + 1),
    ]);
    const list = rows.slice(0, limit);
    const tags = await tagsForPages(db, list.map((r) => r.page.id));

    if (!cursor) {
      await writeAudit(db, { wikiId: wiki.id, actor: auditActor(c), action: "wiki_export", target: { type: "wiki", id: wiki.id, label: wiki.name }, detail: {} });
    }
    return c.json({
      pages: list.map(({ page, bodyMd, parentPageId, position }) => ({
        id: page.id,
        title: page.title,
        bodyMd,
        parentPageId,
        position: position ?? "",
        visibility: page.visibility,
        icon: page.icon,
        cover: page.cover,
        tags: (tags.get(page.id) ?? []).map((t) => t.name),
        createdAt: page.createdAt.toISOString(),
        updatedAt: page.updatedAt.toISOString(),
        firstPublishedAt: page.firstPublishedAt?.toISOString() ?? null,
      })),
      total: Number(counted!.total),
      nextCursor: rows.length > limit ? list.at(-1)!.page.id : null,
    } satisfies ExportPageList);
  });
