import { TAG_NAME_MAX } from "@wiki/shared";
import { describe, expect, it } from "vitest";
import { ApiError, errorMessage } from "../lib/api";
import { deleteTagBody, publishTagBody, tagNameProblem, tagVisibilityNotice } from "./TagSettingsPage";

describe("tagNameProblem", () => {
  it("空と空白だけは、入力を促す", () => {
    expect(tagNameProblem("")).toBe("タグ名を入力してください");
    expect(tagNameProblem("   ")).toBe("タグ名を入力してください");
  });
  it("上限を超えると、上限を伝える。上限ちょうどは通る", () => {
    expect(tagNameProblem("あ".repeat(TAG_NAME_MAX + 1))).toBe(`タグ名は${TAG_NAME_MAX}文字までです`);
    expect(tagNameProblem("あ".repeat(TAG_NAME_MAX))).toBeNull();
  });
  it("前後の空白は無視する", () => {
    expect(tagNameProblem("  要レビュー  ")).toBeNull();
  });
});

describe("deleteTagBody", () => {
  it("付いているページ数を出す", () => {
    expect(deleteTagBody(3)).toContain("3 ページから外れます");
  });
  it("どのページにも付いていないときは、その旨を出す", () => {
    expect(deleteTagBody(0)).toContain("どのページにも付いていません");
  });
});

describe("公開サイトに出すタグ", () => {
  it("確認の文で、タグの名前と、付いている公開中の記事に出ることを伝える", () => {
    const body = publishTagBody("設計", 3);
    expect(body).toContain("「設計」");
    expect(body).toContain("公開中の記事 3 件");
    expect(publishTagBody("設計", 0)).toContain("いまは公開中の記事に付いていない");
  });
  it("切り替えたあと、公開サイトが変わるときだけ、反映までの時間を伝える", () => {
    expect(tagVisibilityNotice({ name: "設計", isPublic: true, publicPageCount: 1 })).toBe("タグ「設計」を公開サイトに出すようにしました。数分後に公開サイトに反映されます。");
    expect(tagVisibilityNotice({ name: "設計", isPublic: false, publicPageCount: 0 })).toBe("タグ「設計」を公開サイトに出さないようにしました。");
  });
  it("削除の確認で、公開サイトからも消えることを伝える", () => {
    expect(deleteTagBody(3, true)).toContain("公開サイトからも消えます");
    expect(deleteTagBody(3)).not.toContain("公開サイト");
  });
});

describe("タグ名の重複（409）", () => {
  it("日本語で、別の名前にするよう伝える", () => {
    const msg = errorMessage(new ApiError(409, "tag_exists", "tag x already exists"));
    expect(msg).toContain("すでにあります");
    expect(msg).not.toContain("already exists");
  });
});
