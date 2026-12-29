import { describe, expect, it } from "vitest";
import { createPageInput, PAGE_TITLE_MAX, reorderStarsInput, savePageDraftInput, savePageInput } from "./page";

const VERSION = "123e4567-e89b-42d3-a456-426614174000";

describe("createPageInput（ページを作る）", () => {
  it("タイトルは、テンプレートから作るときだけ省ける", () => {
    expect(createPageInput.parse({ title: " はじめに " })).toEqual({ title: "はじめに", bodyMd: "" });
    expect(createPageInput.safeParse({ templateId: VERSION }).success).toBe(true);
    expect(createPageInput.safeParse({}).error?.issues[0]?.path).toEqual(["title"]);
    expect(createPageInput.safeParse({ title: "  " }).success).toBe(false);
  });

  it("親は、省くか null で最上位", () => {
    expect(createPageInput.parse({ title: "a", parentPageId: null }).parentPageId).toBeNull();
    expect(createPageInput.safeParse({ title: "a", parentPageId: "" }).success).toBe(false);
    expect(createPageInput.safeParse({ title: "a", parentPageId: "a".repeat(65) }).success).toBe(false);
  });
});

describe("savePageInput と savePageDraftInput（本文の保存と、下書きの自動保存）", () => {
  const input = (title: string, bodyMd = "本文") => ({ baseVersionId: VERSION, title, bodyMd });

  it("空のタイトルは、下書きなら受け、版にするときは受けない", () => {
    expect(savePageDraftInput.safeParse(input("")).success).toBe(true);
    expect(savePageInput.safeParse(input("")).success).toBe(false);
    expect(savePageInput.safeParse(input("  ")).success).toBe(false);
  });

  it("下書きのタイトルは打ちかけのまま残し、版にするときに空白を落とす", () => {
    expect(savePageDraftInput.parse(input("題 ")).title).toBe("題 ");
    expect(savePageInput.parse(input("題 ")).title).toBe("題");
  });

  it("タイトルと本文は、上限ちょうどまで", () => {
    for (const schema of [savePageInput, savePageDraftInput]) {
      expect(schema.safeParse(input("あ".repeat(PAGE_TITLE_MAX), "a".repeat(500_000))).success).toBe(true);
      expect(schema.safeParse(input("あ".repeat(PAGE_TITLE_MAX + 1))).success).toBe(false);
      expect(schema.safeParse(input("題", "a".repeat(500_001))).success).toBe(false);
    }
  });
});

describe("reorderStarsInput（スターの並び替え）", () => {
  it("500件まで。空の id は受けない", () => {
    expect(reorderStarsInput.safeParse({ pageIds: [] }).success).toBe(true);
    expect(reorderStarsInput.safeParse({ pageIds: Array(500).fill("a") }).success).toBe(true);
    expect(reorderStarsInput.safeParse({ pageIds: Array(501).fill("a") }).success).toBe(false);
    expect(reorderStarsInput.safeParse({ pageIds: [""] }).success).toBe(false);
  });
});
