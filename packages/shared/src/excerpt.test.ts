import { describe, expect, it } from "vitest";
import { excerpt } from "./excerpt";

describe("excerpt（一覧や RSS に出す抜粋）", () => {
  it("上限ちょうどまではそのまま、超えたら切って「…」を付ける", () => {
    expect(excerpt("あ".repeat(120))).toBe("あ".repeat(120));
    expect(excerpt("あ".repeat(121))).toBe(`${"あ".repeat(120)}…`);
    expect(excerpt("あいうえお", 3)).toBe("あいう…");
  });

  it("コードブロックは、前後の文を残して丸ごと落とす", () => {
    expect(excerpt("前\n\n```ts\nconst a = 1;\n```\n\n間\n\n```\nb\n```\n\n後")).toBe("前 間 後");
  });

  it("画像と、そのすぐ下の出典を落とす。ほかの段落の「出典」は残す", () => {
    expect(excerpt("![福袋](/images/a.webp)\n\n写真: [公式サイト](https://example.com/)より\n\n本文")).toBe("本文");
    expect(excerpt("本文\n\n出典：公式サイト")).toBe("本文 出典：公式サイト");
  });

  it("埋め込みの行（地図・動画・評価・子ページの一覧・音声）を落とす", () => {
    const embeds = ["https://www.youtube.com/watch?v=dQw4w9WgXcQ", "@rating", "@children", "@audio 0b8f3c1e-5a52-4c8e-9d0e-6f3a1c2b7d41"];
    for (const line of embeds) expect(excerpt(`前\n\n${line}\n\n後`), line).toBe("前 後");
    // 埋め込みにならない行は、本文のまま
    for (const line of ["@children foo=1", "@rating です", "@tile"]) expect(excerpt(`前\n\n${line}\n\n後`), line).toBe(`前 ${line} 後`);
  });

  it("トグルと注記の記号を落とし、見出しと中身を残す", () => {
    expect(excerpt("+++ よくある質問\n\n答え\n\n+++\n\n後")).toBe("よくある質問 答え 後");
    expect(excerpt("> [!WARNING]\n> 注意")).toBe("注意");
  });

  it("リンク・見出し・引用・リスト・区切り線・表の記号を落とす", () => {
    expect(excerpt("## 見出し\n\n[設計](/p/a)と[運用](/p/b)")).toBe("見出し 設計と運用");
    expect(excerpt("> 引用\n\n- a\n* b\n+ c\n  - d\n\n***\n\n_ _ _\n\n後")).toBe("引用 a b c d 後");
    expect(excerpt("| 名前 | 値 |\n|:---|---:|\n| a | 1 |")).toBe("名前 値 a 1");
  });

  it("語を囲む記号は落とし、語の中の記号は残す", () => {
    expect(excerpt("**太字**と`code`と~~消す~~")).toBe("太字とcodeと消す");
    expect(excerpt("_斜体_ と __太字__")).toBe("斜体 と 太字");
    expect(excerpt("run_worker_first と a-b と #1 と 1+1")).toBe("run_worker_first と a-b と #1 と 1+1");
  });
});
