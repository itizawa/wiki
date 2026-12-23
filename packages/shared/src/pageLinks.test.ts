import { describe, expect, it } from "vitest";
import { linkedPageIdsInBody } from "./pageLinks";

const O = "https://wiki.example.com";
const A = "aaaaaaaaaa";
const ids = (md: string) => [...linkedPageIdsInBody(md, O)];

describe("linkedPageIdsInBody", () => {
  it.each([
    ["相対のリンク", `[a](/p/${A})`],
    ["旧URL・見出しつき", `[a](/p/${A}-old-slug#x "題")`],
    ["同じオリジンの絶対 URL", `[a](${O}/p/${A})`],
    ["山かっこのリンク先", `[a](</p/${A}>)`],
    ["文字がコードのリンク", `[\`a\`](/p/${A})`],
    ["画像のリンク", `[![図](/images/x.png)](/p/${A})`],
    ["参照", `[a][x]\n\n[x]: /p/${A}`],
    ["そのまま書いた URL", `詳しくは ${O}/p/${A}.`],
    ["山かっこの URL", `<${O}/p/${A}>`],
    ["タイル", `@tile badge=6 link=/p/${A} 名前`],
    ["引用の中のタイル", `> @tile link=/p/${A}`],
    ["閉じたコードブロックのあと", `\`\`\`\n x\n\`\`\`\n[a](/p/${A})`],
    ["対にならないバッククォートのあと", `\` だけ\n\n[a](/p/${A}) \``],
  ])("数える：%s", (_, md) => expect(ids(md)).toEqual([A]));

  it.each([
    ["コードブロック", `\`\`\`\n[a](/p/${A})\n@tile link=/p/${A}\n\`\`\``],
    ["長い囲みの中の短い囲み", `\`\`\`\`md\n\`\`\`\n[a](/p/${A})\n\`\`\`\n[a](/p/${A})\n\`\`\`\``],
    ["チルダのコードブロック", `~~~\n[a](/p/${A})\n~~~`],
    ["箇条書き・引用の中のコードブロック", `- \`\`\`\n  [a](/p/${A})\n  \`\`\`\n\n> \`\`\`\n> [a](/p/${A})\n> \`\`\``],
    ["閉じていないコードブロック", `\`\`\`\n[a](/p/${A})`],
    ["インラインコード", `\`[a](/p/${A})\` と \`\`[b](/p/${A}) \` \`\``],
    ["別の wiki の URL", `[a](https://other.example.com/p/${A}) https://other.example.com/p/${A}`],
    ["ただの文字", `/p/${A} と 生の <a href="/p/${A}">HTML</a>`],
    ["長い id", `[a](/p/${A}b)`],
    ["ほかの URL の引数", `[a](https://example.com/?u=${O}/p/${A})`],
  ])("数えない：%s", (_, md) => expect(ids(md)).toEqual([]));
});
