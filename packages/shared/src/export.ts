import type { Visibility } from "./page";

/** wiki 全体の書き出し（エクスポート）に使う、1ページ分の中身。限定公開の URL の値（unlisted_key）は入れない。 */
export type ExportPage = {
  id: string;
  title: string;
  /** head 版の本文 */
  bodyMd: string;
  /** 親ページの ID。null なら最上位 */
  parentPageId: string | null;
  /** 兄弟の中の並び（fractional index）。小さい順に並べる */
  position: string;
  visibility: Visibility;
  icon: string | null;
  cover: string | null;
  /** タグの名前（名前順） */
  tags: string[];
  createdAt: string;
  updatedAt: string;
  firstPublishedAt: string | null;
};

/** `GET /admin/w/{key}/export/pages`。ID の順に続きから取る。`nextCursor` が null なら、そこで終わり */
export type ExportPageList = {
  pages: ExportPage[];
  /** 書き出すページの全体の数（ゴミ箱のページは数えない） */
  total: number;
  nextCursor: string | null;
};
