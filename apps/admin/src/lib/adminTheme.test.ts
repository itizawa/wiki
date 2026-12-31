import { describe, expect, it } from "vitest";
import { parseRemembered, wikiKeyFromPath } from "./adminTheme";

describe("wikiKeyFromPath", () => {
  it("/w/{key}/... の key を返す", () => {
    expect(wikiKeyFromPath("/w/research/settings/appearance")).toBe("research");
    expect(wikiKeyFromPath("/w/docs")).toBe("docs");
  });
  it("wiki の外の画面は null", () => {
    expect(wikiKeyFromPath("/")).toBeNull();
    expect(wikiKeyFromPath("/admin/wikis")).toBeNull();
  });
});

describe("parseRemembered", () => {
  it("wiki ごとのテーマの key だけを読み、文字列でない項目は捨てる", () => {
    expect(parseRemembered('{"docs":"owl","notes":1,"wiki":null}')).toEqual({ docs: "owl" });
    for (const raw of [null, "null", "[]", '["owl"]', '"owl"', "1"]) expect(parseRemembered(raw)).toEqual({});
  });
});
