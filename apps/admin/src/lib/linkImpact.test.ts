import type { Backlink } from "@wiki/shared";
import { describe, expect, it } from "vitest";
import { linkImpactText, NO_LINK_IMPACT } from "./linkImpact";

const page = (title: string): Backlink => ({ id: title, title, icon: null, visibility: "public" });

describe("切れるリンク元の知らせ", () => {
  it("無ければ何も足さない", () => {
    expect(linkImpactText(NO_LINK_IMPACT)).toBe("");
  });

  it("件数と名前を出す。トップの自由記述も1件に数える", () => {
    expect(linkImpactText({ pages: [page("A")], home: true })).toBe(
      "\n\n次の 2 件からのリンクが切れて、ただの文字になります。\n・公開サイトのトップの自由記述\n・A",
    );
  });

  it("多いときは先頭の3件と、残りの件数にする", () => {
    const text = linkImpactText({ pages: ["A", "B", "C", "D", "E"].map(page), home: false });
    expect(text).toContain("次の 5 件");
    expect(text.endsWith("・A\n・B\n・C\nほか 2 件")).toBe(true);
    expect(linkImpactText({ pages: ["A", "B", "C"].map(page), home: false })).not.toContain("ほか");
  });

  it("調べられなかったことを伝える", () => {
    expect(linkImpactText(null)).toContain("リンク元を確かめられませんでした");
  });
});
