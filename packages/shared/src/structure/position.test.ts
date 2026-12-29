import { describe, expect, it } from "vitest";
import { isValidPosition, positionAfterLast, positionAtIndex, positionBetween, renumber } from "./position";
import { comparePosition, type TreeNode } from "./types";

const node = (nodeId: string, position: string): TreeNode => ({ nodeId, pageId: nodeId, parentNodeId: null, position });
const between = (p: string | null, before: string | null, after: string | null) =>
  p !== null && (before === null || comparePosition(before, p) < 0) && (after === null || comparePosition(p, after) < 0);

describe("positionAtIndex（兄弟の中の、決まった場所に入れる）", () => {
  const siblings = [node("a", "a0"), node("b", "a1"), node("c", "a2")];

  it("先頭・途中・末尾の、それぞれの間に入る", () => {
    expect(between(positionAtIndex(siblings, 0), null, "a0")).toBe(true);
    expect(between(positionAtIndex(siblings, 1), "a0", "a1")).toBe(true);
    expect(between(positionAtIndex(siblings, 2), "a1", "a2")).toBe(true);
    expect(between(positionAtIndex(siblings, 3), "a2", null)).toBe(true);
  });

  it("兄弟がいなければ、最初の位置になる", () => {
    expect(positionAtIndex([], 0)).toBe(positionBetween(null, null));
  });

  it("前後が同じ位置か逆順なら null（呼ぶ側が振り直す）", () => {
    expect(positionAtIndex([node("a", "a0"), node("b", "a0")], 1)).toBeNull();
    expect(positionAtIndex([node("a", "a1"), node("b", "a0")], 1)).toBeNull();
    // 同じ位置の外側なら入れられる
    expect(between(positionAtIndex([node("a", "a0"), node("b", "a0")], 2), "a0", null)).toBe(true);
  });

  it("壊れた位置が混ざっていても、例外にせず null", () => {
    expect(positionAtIndex([node("a", "!")], 1)).toBeNull();
  });
});

describe("positionAfterLast（末尾に足す）", () => {
  it("並び順で最後のものの後ろに入る（渡した順では決めない）", () => {
    expect(between(positionAfterLast([node("c", "a2"), node("a", "a0"), node("b", "a1")]), "a2", null)).toBe(true);
    expect(positionAfterLast([])).toBe(positionBetween(null, null));
  });
});

describe("renumber（振り直し）", () => {
  it("同じ数だけ、小さい順の、重ならない位置を返す", () => {
    const positions = renumber([node("a", "a0"), node("b", "a0"), node("c", "a0")]);
    expect(positions).toHaveLength(3);
    expect(new Set(positions).size).toBe(3);
    expect([...positions].sort(comparePosition)).toEqual(positions);
  });
});

describe("isValidPosition（外から渡された位置）", () => {
  it("使える位置だけを通す", () => {
    expect(isValidPosition("a0")).toBe(true);
    expect(isValidPosition(positionBetween("a0", "a1"))).toBe(true);
    for (const bad of ["", "a0!", "!a0", "a 0", "あ", "0", "a", "a00"]) expect(isValidPosition(bad), bad).toBe(false);
  });
});
