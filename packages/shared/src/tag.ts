import { z } from "zod";

/**
 * タグ：ページに付けるラベル。wiki ごとに管理者が作り、ページへの付け外しは編集者以上ができる。
 * 公開サイトに出るのは、管理者が「公開する」にしたタグだけ（既定は公開しない）。公開しないタグは、管理のためだけに使う。
 */

export const TAG_NAME_MAX = 40;

/** タグ名。前後の空白は落とし、空白だけは不可。同じ wiki の中で重ならない（重なりは API が 409 で返す） */
export const tagNameSchema = z.string().trim().min(1, "タグ名を入力してください").max(TAG_NAME_MAX, `タグ名は${TAG_NAME_MAX}文字までです`);

export const createTagInput = z.object({ name: tagNameSchema });
export type CreateTagInput = z.infer<typeof createTagInput>;

export const renameTagInput = z.object({ name: tagNameSchema });
export type RenameTagInput = z.infer<typeof renameTagInput>;

/** `PATCH /admin/w/{key}/tags/{id}`：名前の変更と、「公開する」の切り替え。渡したものだけを変える */
export const updateTagInput = z
  .object({ name: tagNameSchema.optional(), isPublic: z.boolean().optional() })
  .refine((v) => v.name !== undefined || v.isPublic !== undefined, "変える項目を1つ以上指定してください");
export type UpdateTagInput = z.infer<typeof updateTagInput>;

/** ページに付いているタグ */
export type PageTag = { id: string; name: string };

/**
 * wiki のタグ一覧の1件。pageCount は、付いているページの数（ゴミ箱のページは数えない）。
 * publicPageCount は、そのうち公開中のページの数（限定公開は数えない）。isPublic なら、このページに公開サイトでタグが出る
 */
export type WikiTag = PageTag & { isPublic: boolean; pageCount: number; publicPageCount: number; createdAt: string };

/** `GET /admin/w/{key}/tags` */
export type TagList = { tags: WikiTag[] };

/** タグを付け外ししたあとの、そのページのタグ（名前順） */
export type PageTagList = { tags: PageTag[] };
