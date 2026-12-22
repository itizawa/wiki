import type { ManifestPage } from "@wiki/shared";
import { describe, expect, it } from "vitest";
import { siteTags } from "./tags";

const page = (id: string, tags?: ManifestPage["tags"]): ManifestPage => ({
  id,
  path: `/p/${id}`,
  title: id,
  icon: null,
  cover: null,
  bodyMd: "",
  firstPublishedAt: "2026-10-01T00:00:00.000Z",
  revisedAt: "2026-10-01T00:00:00.000Z",
  monetization: null,
  ...(tags && { tags }),
});
const design = { id: "t-design", name: "設計" };
const guide = { id: "t-guide", name: "ガイド" };

describe("siteTags", () => {
  it("タグごとに記事を集める。タグは名前順、記事はマニフェストの順", () => {
    const tags = siteTags([page("new", [design]), page("old", [guide, design])]);
    expect(tags.map((t) => [t.name, t.path, t.pages.map((p) => p.id)])).toEqual([
      ["ガイド", "/tags/t-guide", ["old"]],
      ["設計", "/tags/t-design", ["new", "old"]],
    ]);
  });
  it("古い API のマニフェスト（tags が無い）では、タグが1つも無いとみなす", () => {
    expect(siteTags([page("a"), page("b")])).toEqual([]);
  });
});
