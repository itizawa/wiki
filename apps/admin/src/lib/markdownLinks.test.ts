import { describe, expect, it } from "vitest";
import { rewriteMarkdownLinks } from "./markdownLinks";

/** `/p/a` は `a.md` に、`https://wiki.test/p/a` は「ページA」という名前つきで `a.md` に書き換える。 */
const rewrite = (md: string) =>
  rewriteMarkdownLinks(md, (href) => {
    const m = /^(?:https:\/\/wiki\.test)?\/p\/(\w+)(#.*)?$/.exec(href);
    return m ? { href: `${m[1]}.md${m[2] ?? ""}`, label: "ページ[A]" } : null;
  });
const unchanged = (md: string) => expect(rewrite(md)).toBe(md);

describe("リンクの書き換え", () => {
  it("リンク・画像・タイトルつき・<> で囲んだ行き先・参照の定義・HTML を書き換え、ほかの文字は変えない", () => {
    expect(rewrite("前 [文字](/p/a) と ![説明](/p/b \"題\") と [c](</p/c>) 後")).toBe('前 [文字](a.md) と ![説明](b.md "題") と [c](c.md) 後');
    expect(rewrite("[![絵](/p/a)](/p/b#見出し)")).toBe("[![絵](a.md)](b.md#見出し)");
    expect(rewrite("[名前][r]\n\n[r]: /p/a \"題\"")).toBe('[名前][r]\n\n[r]: a.md "題"');
    expect(rewrite(`<img alt="x" src="/p/a" width="3"> <a href='/p/b'>b</a>`)).toBe(`<img alt="x" src="a.md" width="3"> <a href="b.md">b</a>`);
    expect(rewrite("- [ ] [a](/p/a)\r\n  - [b](/p/b)\r\n\r\n> [c](/p/c)\n\n| [d](/p/d) | x |")).toBe("- [ ] [a](a.md)\r\n  - [b](b.md)\r\n\r\n> [c](c.md)\n\n| [d](d.md) | x |");
  });

  it("URL だけのものは、文字を付けたリンクにする。リンクの文字の中では変えない", () => {
    expect(rewrite("https://wiki.test/p/a")).toBe("[ページ\\[A\\]](a.md)");
    expect(rewrite("見て：https://wiki.test/p/a。<https://wiki.test/p/b>")).toBe("見て：[ページ\\[A\\]](a.md)。[ページ\\[A\\]](b.md)");
    expect(rewrite("[https://wiki.test/p/a](https://wiki.test/p/a)")).toBe("[https://wiki.test/p/a](a.md)");
    unchanged("https://example.com/?u=https://wiki.test/p/a");
  });

  it("行き先が対象でないもの、リンクでない文字、エスケープしたかっこは変えない", () => {
    unchanged("[外](https://example.com/p/a) /p/a [未完](/p/a \\[x](/p/a) [注^1]\n\n[^1]: /p/a");
  });

  it("コードの中は変えない", () => {
    unchanged("`[a](/p/a)` と ``[b](/p/b) ` https://wiki.test/p/b``");
    unchanged("```md\n[a](/p/a)\n\n~~~\n[b](/p/b)\n````");
    unchanged("~~~\n[a](/p/a)");
    unchanged("段落\n\n    [a](/p/a)\n\n    [b](/p/b)");
    unchanged("- 項目\n\n  ```\n  [a](/p/a)\n  ```\n\n      [b](/p/b)");
    unchanged("> ```\n> [a](/p/a)\n> ```");
    unchanged("<pre>\n[a](/p/a)\n</pre>");
  });

  it("コードの外に戻ったら、また書き換える", () => {
    expect(rewrite("```\n[a](/p/a)\n```\n[a](/p/a)")).toBe("```\n[a](/p/a)\n```\n[a](a.md)");
    expect(rewrite("> ```\n> [a](/p/a)\n\n[a](/p/a)")).toBe("> ```\n> [a](/p/a)\n\n[a](a.md)");
    // リストの中の字下げと、段落の続きの字下げは、コードではない
    expect(rewrite("1. 項目\n\n    [a](/p/a)\n    - [b](/p/b)")).toBe("1. 項目\n\n    [a](a.md)\n    - [b](b.md)");
    expect(rewrite("段落\n    [a](/p/a)")).toBe("段落\n    [a](a.md)");
    // 閉じていない「`」は、次の段落の「`」とつながらない
    expect(rewrite("a ` b\n\n[a](/p/a) ` c")).toBe("a ` b\n\n[a](a.md) ` c");
  });

  it("独自の記法の行は変えない", () => {
    unchanged("@tile badge=6 link=/p/abcdefghij https://wiki.test/p/a\n@children depth=2");
  });
});
