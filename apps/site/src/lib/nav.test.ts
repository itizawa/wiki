import { describe, expect, it } from "vitest";
import { navTreeOf, type NavItem } from "./nav";

const item = (nodeId: string, children: NavItem[] = []): NavItem => ({ nodeId, title: nodeId, icon: null, href: `/p/${nodeId}`, children });

describe("navTreeOf", () => {
  const main = [item("a", [item("b")]), { ...item("c"), icon: "📝" }];

  it("picks the tree by its key", () => {
    expect(navTreeOf({ trees: { main } }, "main")).toEqual(main);
    expect(navTreeOf({ trees: { main: [] } }, "main")).toEqual([]);
    expect(navTreeOf({ trees: { main } }, "other")).toBeNull();
    expect(navTreeOf({ trees: { main } }, "")).toBeNull();
  });

  it("returns null for data of another shape, at any depth (the first items stay on the page)", () => {
    const { children: _, ...noChildren } = item("b");
    for (const data of [
      null,
      "<html>",
      [],
      {},
      { trees: null },
      { trees: { main: {} } },
      { trees: { main: [null] } },
      { trees: { main: [{ ...item("a"), title: 1 }] } },
      { trees: { main: [{ ...item("a"), children: [noChildren] }] } },
    ]) {
      expect(navTreeOf(data, "main")).toBeNull();
    }
  });
});
