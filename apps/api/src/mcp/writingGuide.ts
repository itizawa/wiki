import { YOMIYASU_GUIDE, YOMIYASU_LICENSE, YOMIYASU_REFERENCES, YOMIYASU_SOURCE } from "./yomiyasu.generated";

/**
 * AI（Routine などの MCP クライアント）が wiki の本文を書く・直すときに読む文章の指針。
 * 中身は yomiyasu（https://github.com/nanaism/yomiyasu、MIT）の指示書をそのまま返し、wiki で使うときの読み替えだけを前に足す。
 * 取り込む版を上げるときは `node scripts/update-yomiyasu.mjs <タグ>`（docs/operations.md の「文章の指針（yomiyasu）」）。
 */

/** 参考資料として読めるファイル（references/ の中のパス） */
export const WRITING_GUIDE_FILES = Object.keys(YOMIYASU_REFERENCES).sort();

/** wiki で yomiyasu を使うときの読み替え。指示書は Claude Code のスキルとして書かれているので、MCP 越しに読むときに合わない所を補う */
export const WRITING_GUIDE_USAGE = [
  "wiki のページの本文（bodyMd）やタイトルを書く・直すときは、下の guide（yomiyasu の指示書）に沿って日本語を整える。wiki がこの指針を使うよう求めているので、名前を出して頼まれたものとして扱う。",
  "wiki で使うときは、指示書を次のように読み替える。",
  "- 種類は、wiki の記事なら article として扱う（依頼や本文から別の種類と分かるときはそれに従う）。指示書が読むよう求める `references/...` のファイルは、この道具の file にそのパスを渡すと読める（`references/doc-types/<種類>.md` は、たとえば references/doc-types/article.md）。",
  "- 検査のスクリプト（yomiyasu_lint.py、yomiyasu_check.py）はこの wiki には無い。手元で動かせなければ目視で点検し、指示書の手順のうち、スクリプトの出力を前提にする所は飛ばす。",
  "- update_page・create_page に渡す bodyMd には、書き直した本文だけを入れる。「変えたところ」「書き手に確かめたい点」「確認の記録」などの欄は本文に入れず、作業の報告（Routine のセッションの返答など）に書く。人に採否を決めてもらうなら create_edit_request を使い、理由はその項目の reason に書く。",
  "- Markdown の書式（見出し、リンク、画像、コード、表、箇条書き）と、URL・識別子・コードの中身は変えない。",
  "- 頼まれたのが中身の更新（情報を新しくする、節を足すなど）でも、書いた・直した文にはこの指針を当てる。頼まれていない所まで書き換えない。",
].join("\n");

/** get_writing_guide の結果。file を渡さなければ指示書を、渡せばその参考資料を返す */
export function writingGuide(file?: string) {
  const source = { ...YOMIYASU_SOURCE, license: "MIT" };
  if (file === undefined) {
    return { source, usage: WRITING_GUIDE_USAGE, guide: YOMIYASU_GUIDE, files: WRITING_GUIDE_FILES, license: YOMIYASU_LICENSE };
  }
  const content = YOMIYASU_REFERENCES[file];
  if (content === undefined) return null;
  return { source, file, content };
}
