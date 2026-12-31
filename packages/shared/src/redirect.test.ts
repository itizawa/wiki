import { describe, expect, it } from "vitest";
import { publicRoutesSchema, resolvePagePath } from "./redirect";
import { isoToJstLocal, jstDate, jstLocalToIso } from "./time";

const routes = { canonical: { abcdefghij: "/p/abcdefghij" }, gone: ["zzzzzzzzzz"] };

describe("resolvePagePath", () => {
  it("redirects legacy URLs that carry a slug to /p/{id}", () => {
    expect(resolvePagePath("/p/abcdefghij-old", routes)).toEqual({ status: 301, location: "/p/abcdefghij" });
    expect(resolvePagePath("/p/abcdefghij-%E8%A8%AD%E8%A8%88/", routes)).toEqual({ status: 301, location: "/p/abcdefghij" });
  });

  it("does nothing for the canonical URL itself", () => {
    expect(resolvePagePath("/p/abcdefghij/", routes)).toBeNull();
    expect(resolvePagePath("/p/abcdefghij", routes)).toBeNull();
  });

  it("returns 410 for deleted articles and null for unknown ones", () => {
    expect(resolvePagePath("/p/zzzzzzzzzz-x", routes)).toEqual({ status: 410 });
    expect(resolvePagePath("/p/zzzzzzzzzz", routes)).toEqual({ status: 410 });
    expect(resolvePagePath("/p/yyyyyyyyyy-x", routes)).toBeNull();
    expect(resolvePagePath("/t/main/", routes)).toBeNull();
  });
});

describe("JST helpers", () => {
  it("converts between JST wall time and UTC", () => {
    const iso = jstLocalToIso("2026-10-10T07:00");
    expect(new Date(iso).toISOString()).toBe("2026-10-09T22:00:00.000Z");
    expect(isoToJstLocal("2026-10-09T22:00:00.000Z")).toBe("2026-10-10T07:00");
    expect(jstDate("2026-10-09T22:00:00.000Z")).toBe("2026-10-10");
  });
});

describe("publicRoutesSchema", () => {
  it("accepts what the build writes, and refuses a file without the maps", () => {
    expect(publicRoutesSchema.parse(routes)).toEqual(routes);
    for (const broken of [null, [], {}, { canonical: {} }, { canonical: { abcdefghij: 1 }, gone: [] }, { canonical: {}, gone: "zzzzzzzzzz" }]) {
      expect(publicRoutesSchema.safeParse(broken).success).toBe(false);
    }
  });
});
