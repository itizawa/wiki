import { describe, expect, it } from "vitest";
import { costPeriod } from "./costs";

describe("costPeriod（UTC の年月）", () => {
  it("月は UTC で変わる", () => {
    expect(costPeriod(new Date("2026-12-31T23:59:59Z"))).toBe("2026-12");
    expect(costPeriod(new Date("2027-01-01T00:00:00Z"))).toBe("2027-01");
  });
  it("前の月に、年をまたいで戻れる（31日からでも、月を飛ばさない）", () => {
    expect(costPeriod(new Date("2027-01-15T00:00:00Z"), 1)).toBe("2026-12");
    expect(costPeriod(new Date("2027-03-31T00:00:00Z"), 1)).toBe("2027-02");
  });
});
