import { describe, expect, it } from "vitest";
import { isRecord } from "./json";

describe("isRecord", () => {
  it("accepts only plain JSON objects", () => {
    expect(isRecord({})).toBe(true);
    expect(isRecord({ a: 1 })).toBe(true);
    for (const value of [null, undefined, [], [{}], "x", 1, true]) expect(isRecord(value)).toBe(false);
  });
});
