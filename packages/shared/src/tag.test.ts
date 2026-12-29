import { describe, expect, it } from "vitest";
import { createTagInput, renameTagInput, TAG_NAME_MAX, updateTagInput } from "./tag";

describe("タグの入力", () => {
  it("名前は前後の空白を落とし、空と長すぎるものは受けない", () => {
    for (const input of [createTagInput, renameTagInput]) {
      expect(input.parse({ name: "  道の駅 " })).toEqual({ name: "道の駅" });
      expect(input.safeParse({ name: "　 " }).success).toBe(false);
      expect(input.safeParse({ name: "あ".repeat(TAG_NAME_MAX) }).success).toBe(true);
      expect(input.safeParse({ name: "あ".repeat(TAG_NAME_MAX + 1) }).success).toBe(false);
    }
  });

  it("変更は、名前か「公開する」のどちらかがあればよい（公開しないにするのも変更）", () => {
    expect(updateTagInput.parse({ name: "道の駅" })).toEqual({ name: "道の駅" });
    expect(updateTagInput.parse({ isPublic: false })).toEqual({ isPublic: false });
    expect(updateTagInput.safeParse({}).success).toBe(false);
  });
});
