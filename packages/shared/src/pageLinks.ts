import { pageIdOfHref } from "./linkCard";
import type { Visibility } from "./page";
import { matchTile } from "./tile";

/** リンク元のページ（`GET /pages/:id/backlinks` の1行） */
export type Backlink = {
  id: string;
  title: string;
  icon: string | null;
  visibility: Visibility;
};

/** そのページにリンクしているページの一覧（最新の版の本文から。タイトル順） */
export type BacklinkList = { pages: Backlink[] };

/**
 * ページを非公開にする・ゴミ箱に入れる・限定公開に狭めると、いまの公開サイトでリンクが切れるリンク元
 * （`GET /pages/:id/link-impact`）。
 */
export type LinkImpact = {
  /** 公開中・限定公開中のページ（公開版の本文にリンクがあるもの。タイトル順） */
  pages: Backlink[];
  /** 公開サイトのトップの自由記述にもリンクがあるか */
  home: boolean;
};

/** 引用（`>`）と箇条書きの印。この後ろにもコードブロックを書ける */
const CONTAINER = /^(?:[ \t]*(?:>|[-*+][ \t]|\d{1,9}[.)][ \t]))*[ \t]*/;

/** コードブロックとインラインコードを取り除く。閉じていないコードブロックは、最後までコードとして扱う。 */
function withoutCode(md: string): string {
  let fence: string | null = null;
  const lines: string[] = [];
  for (const line of md.split("\n")) {
    const rest = line.slice(CONTAINER.exec(line)![0].length);
    if (fence !== null) {
      const close = /^(`{3,}|~{3,})[ \t]*$/.exec(rest);
      if (close?.[1]!.startsWith(fence)) fence = null;
      continue;
    }
    const open = /^(`{3,}(?=[^`]*$)|~{3,})/.exec(rest);
    // コードブロックの前後の段落がつながらないよう、空行を残す
    if (open) lines.push("");
    if (open) fence = open[1]!;
    else lines.push(line);
  }
  // インラインコードは段落をまたがない
  return lines
    .join("\n")
    .split(/\n[ \t]*\n/)
    .map((block) => block.replace(/(?<![`\\])(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g, ""))
    .join("\n\n");
}

/**
 * 本文を公開サイトに出したときに、この wiki のページへのリンクになるもの（`@tile` の `link=` を含む）の、ページの id。
 * 公開サイトのリンクの読み方（`apps/site/src/lib/markdown.ts`）に合わせ、コードの中の URL と、別のオリジンの絶対 URL は数えない。
 */
export function linkedPageIdsInBody(md: string, origin: string): Set<string> {
  const text = withoutCode(md);
  const own = origin.toLowerCase();
  const ids = new Set<string>();
  const add = (href: string) => {
    const id = pageIdOfHref(href, (o) => o === own);
    if (id) ids.add(id);
  };
  // `[文字](URL)`、`[名前]: URL`
  for (const m of text.matchAll(/(?<!\\)\](?:\(\s*|:[ \t]*)(?:<([^>\n]*)>|([^\s)]+))/g)) add(m[1] ?? m[2]!);
  // そのまま書いた URL と `<URL>`。文の終わりの記号は URL に入れない
  for (const m of text.matchAll(/(?<![\w/=?&%.-])(https?:\/\/[^\s<>)\]]+)/gi)) add(m[1]!.replace(/[?!.,:;*_~'"]+$/, ""));
  for (const line of text.split("\n")) {
    const id = matchTile(line.replace(/^(?:[ \t]*>[ \t]?)+/, ""))?.options.pageId;
    if (id) ids.add(id);
  }
  return ids;
}
