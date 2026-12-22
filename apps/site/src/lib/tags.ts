import type { ManifestPage } from "@wiki/shared";

/** 公開サイトに出すタグと、それが付いた公開中の記事 */
export type SiteTag = {
  id: string;
  name: string;
  /** タグ別の一覧のパス。名前を変えても URL が変わらないよう、ID を使う */
  path: string;
  /** 並びは新着一覧と同じ（マニフェストの `pages` の順） */
  pages: ManifestPage[];
};

/** タグの一覧のページ */
export const TAGS_PATH = "/tags";

export const tagPath = (id: string) => `${TAGS_PATH}/${id}`;

/**
 * 公開中の記事に付いているタグ（名前順）。記事が1つも無いタグは、記事の側から集めるので入らない。
 * タグは記事ごとに持つ（マニフェストの `pages[].tags`）。古い API のマニフェストには無いので、無ければ空とみなす。
 */
export function siteTags(pages: readonly ManifestPage[]): SiteTag[] {
  const byId = new Map<string, SiteTag>();
  for (const page of pages) {
    for (const { id, name } of page.tags ?? []) {
      let tag = byId.get(id);
      if (!tag) byId.set(id, (tag = { id, name, path: tagPath(id), pages: [] }));
      tag.pages.push(page);
    }
  }
  return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name, "ja") || (a.id < b.id ? -1 : 1));
}
