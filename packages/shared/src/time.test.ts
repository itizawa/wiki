import { describe, expect, it } from "vitest";
import { addDays, isoToJstLocal, jstDate, jstLocalToIso } from "./time";

describe("日時（保存は UTC、入出力は JST）", () => {
  it("JST の時刻を ISO にし、元に戻せる", () => {
    expect(jstLocalToIso("2026-12-29T07:30")).toBe("2026-12-29T07:30:00+09:00");
    expect(isoToJstLocal(jstLocalToIso("2026-12-29T07:30"))).toBe("2026-12-29T07:30");
  });

  it("形の違う時刻は受けない", () => {
    for (const bad of ["2026-12-29", "2026-12-29T07:30:00", "x2026-12-29T07:30", "2026-12-29 07:30", ""]) {
      expect(() => jstLocalToIso(bad), bad).toThrow(/invalid local datetime/);
    }
  });

  it("日付は JST の0時で変わる", () => {
    expect(jstDate("2026-12-28T14:59:59Z")).toBe("2026-12-28");
    expect(jstDate("2026-12-28T15:00:00Z")).toBe("2026-12-29");
  });

  it("日数は、月と年をまたいで足し引きできる", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2027-03-01", -1)).toBe("2027-02-28");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(addDays("2026-12-29", 0)).toBe("2026-12-29");
  });
});
