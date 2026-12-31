import { describe, expect, it } from "vitest";
import { isBoolean, isNumber, isStrings, readStored } from "./storage";

describe("readStored", () => {
  it("残してあった値を返す", () => {
    expect(readStored("false", true, isBoolean)).toBe(false);
    expect(readStored("300", 264, isNumber)).toBe(300);
    expect(readStored('["a","b"]', [], isStrings)).toEqual(["a", "b"]);
  });
  it("無い・JSON でない・別の形の値なら、はじめの値に戻す", () => {
    expect(readStored(null, 264, isNumber)).toBe(264);
    for (const raw of ["", "not json", "null", "{}", '"300"']) {
      expect(readStored(raw, 264, isNumber)).toBe(264);
      expect(readStored(raw, true, isBoolean)).toBe(true);
      // 畳んだページの一覧。オブジェクトのまま使うと、サイドバーを描くところで落ちる
      expect(readStored<string[]>(raw, [], isStrings)).toEqual([]);
    }
    expect(readStored<string[]>("[1]", [], isStrings)).toEqual([]);
  });
});
