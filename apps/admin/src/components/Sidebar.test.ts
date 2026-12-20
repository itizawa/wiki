import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const source = readFileSync(fileURLToPath(new URL("./Sidebar.tsx", import.meta.url)), "utf8");

describe("Sidebar のナビ", () => {
  it.each([
    ["/w/\\$wikiKey/templates", "テンプレート"],
    ["/w/\\$wikiKey/trash", "ゴミ箱"],
  ])("%s への項目を、ラベル「%s」つきで常に出す", (to, label) => {
    expect(source).toMatch(new RegExp(`<NavItem to="${to}"[^\\n]*>\\s*${label}\\s*</NavItem>`));
  });

  it("テンプレートとゴミ箱は exact を付けず、下の階層でも選ばれた見た目になる", () => {
    expect(source).not.toMatch(/<NavItem to="\/w\/\$wikiKey\/(templates|trash)" exact/);
  });
});

describe("Sidebar のまとまり（NavGroup）", () => {
  const groups = [...source.matchAll(/<NavGroup id="(\w+)" label="[^"]+" screens=\{\[([^\]]*)\]\}>([\s\S]*?)<\/NavGroup>/g)];

  it("折りたたむまとまりがある", () => {
    expect(groups.map((g) => g[1])).toEqual(["plan", "manage"]);
  });

  it.each(groups.map((g) => [g[1] ?? "", g[2] ?? "", g[3] ?? ""] as const))("%s の中の画面は、すべて screens に入っている（開いたら自動で開く）", (_id, screens, body) => {
    const listed = [...screens.matchAll(/"(\w+)"/g)].map((m) => m[1]);
    const items = [...body.matchAll(/<NavItem to="\/w\/\$wikiKey\/(\w+)"/g)].map((m) => m[1]);
    expect(items.length).toBeGreaterThan(0);
    expect([...items].sort()).toEqual([...listed].sort());
  });
});
