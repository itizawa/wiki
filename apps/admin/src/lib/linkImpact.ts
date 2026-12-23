import type { LinkImpact } from "@wiki/shared";
import { api } from "./api";

export const NO_LINK_IMPACT: LinkImpact = { pages: [], home: false };

/** 切れるリンク元を調べる。調べられなければ null（操作は止めず、確認に書く）。 */
export const checkLinkImpact = (pageId: string, input: Parameters<typeof api.linkImpact>[1]): Promise<LinkImpact | null> =>
  api.linkImpact(pageId, input).catch(() => null);

/** 確認に名前を出すリンク元の数。残りは「ほか n 件」にまとめる */
const SHOWN = 3;

/** 確認ダイアログの文の後ろに足す、切れるリンク元の知らせ。切れるリンクが無ければ空文字。 */
export function linkImpactText(impact: LinkImpact | null): string {
  if (!impact) return "\n\nリンク元を確かめられませんでした。公開サイトに、切れるリンクが残るかもしれません。";
  const names = [...(impact.home ? ["公開サイトのトップの自由記述"] : []), ...impact.pages.map((p) => p.title)];
  if (names.length === 0) return "";
  const rest = names.length - SHOWN;
  return [
    `\n\n次の ${names.length} 件からのリンクが切れて、ただの文字になります。`,
    ...names.slice(0, SHOWN).map((name) => `・${name}`),
    ...(rest > 0 ? [`ほか ${rest} 件`] : []),
  ].join("\n");
}
