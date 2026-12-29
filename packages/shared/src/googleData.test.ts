import { describe, expect, it } from "vitest";
import { ga4ReportInput, GSC_ROW_LIMIT_DEFAULT, GSC_ROW_LIMIT_MAX, gaPropertyIdSchema, gscQueryInput, isGoogleDataFailure, searchConsoleSiteSchema, updateWikiGooglePropertiesInput } from "./googleData";

describe("つなぐプロパティ", () => {
  it("Search Console は、ドメインか URL プレフィックスの形だけ", () => {
    expect(searchConsoleSiteSchema.parse(" sc-domain:example.com ")).toBe("sc-domain:example.com");
    for (const ok of ["sc-domain:docs.example.co.jp", "https://example.com/", "http://example.com/wiki/"]) expect(searchConsoleSiteSchema.safeParse(ok).success, ok).toBe(true);
    for (const bad of ["example.com", "sc-domain:example", "x sc-domain:example.com", "sc-domain:example.com/a", "https://example.com", "ftp://example.com/", "x https://example.com/", "https://example.com/ a", ""]) {
      expect(searchConsoleSiteSchema.safeParse(bad).success, bad).toBe(false);
    }
  });

  it("GA4 は数字だけのプロパティ ID（測定 ID の G- は受けない）", () => {
    expect(gaPropertyIdSchema.parse(" 123456789 ")).toBe("123456789");
    for (const bad of ["G-ABCDEF1234", "123", "1".repeat(21), "1234x", "x1234"]) expect(gaPropertyIdSchema.safeParse(bad).success, bad).toBe(false);
  });

  it("null で外せるが、項目は省けない", () => {
    expect(updateWikiGooglePropertiesInput.safeParse({ searchConsoleSite: null, gaPropertyId: null }).success).toBe(true);
    expect(updateWikiGooglePropertiesInput.safeParse({ searchConsoleSite: null }).success).toBe(false);
  });

  it("取れなかった理由は、決まった値だけ", () => {
    expect(isGoogleDataFailure("quota")).toBe(true);
    expect(isGoogleDataFailure("other")).toBe(false);
    expect(isGoogleDataFailure(null)).toBe(false);
  });
});

describe("MCP の gsc_query と ga4_report の引数", () => {
  const range = { wiki: "docs", startDate: "2026-12-01", endDate: "2026-12-28" };

  it("省いた項目は既定になる", () => {
    expect(gscQueryInput.parse(range)).toEqual({ ...range, dimensions: [], rowLimit: GSC_ROW_LIMIT_DEFAULT });
    expect(ga4ReportInput.parse({ ...range, metrics: ["screenPageViews"] })).toEqual({ ...range, metrics: ["screenPageViews"], dimensions: [] });
  });

  it("開始日は、終了日と同じか前だけ。違えば startDate の誤りとして返す", () => {
    for (const [schema, extra] of [[gscQueryInput, {}], [ga4ReportInput, { metrics: ["sessions"] }]] as const) {
      const of = (startDate: string, endDate: string) => schema.safeParse({ ...range, ...extra, startDate, endDate });
      expect(of("2026-12-28", "2026-12-28").success).toBe(true);
      expect(of("2026-12-29", "2026-12-28").error?.issues[0]?.path).toEqual(["startDate"]);
      for (const bad of ["2026/12/01", "2026-12-1", "2026-12-01T00:00", "x2026-12-01"]) expect(of(bad, "2026-12-28").success, bad).toBe(false);
    }
  });

  it("行数は1から上限まで", () => {
    const of = (rowLimit: number) => gscQueryInput.safeParse({ ...range, rowLimit }).success;
    expect([of(1), of(GSC_ROW_LIMIT_MAX)]).toEqual([true, true]);
    expect([of(0), of(GSC_ROW_LIMIT_MAX + 1), of(1.5)]).toEqual([false, false, false]);
  });

  it("絞り込みは、決まった項目と演算子だけ。空の文字では絞り込めない", () => {
    const of = (filter: object) => gscQueryInput.safeParse({ ...range, filters: [{ dimension: "page", operator: "contains", expression: "/p/", ...filter }] }).success;
    expect(of({})).toBe(true);
    expect([of({ dimension: "x" }), of({ operator: "x" }), of({ expression: "" })]).toEqual([false, false, false]);
  });

  it("GA4 の指標は1つ以上10個まで。名前に使えない文字は受けない", () => {
    const of = (metrics: string[]) => ga4ReportInput.safeParse({ ...range, metrics }).success;
    expect([of(["sessions"]), of(["customEvent:a_1"]), of(Array(10).fill("sessions"))]).toEqual([true, true, true]);
    expect([of([]), of(Array(11).fill("sessions")), of(["1a"]), of(["a b"]), of(["a-b"]), of([""])]).toEqual(Array(6).fill(false));
  });
});
