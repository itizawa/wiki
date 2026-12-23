import { linkedPageIdsInBody, type ManifestPage } from "@wiki/shared";
import { describe, expect, it } from "vitest";
import { backlinksByPage, linkedPageIds } from "./backlinks";

const page = (id: string, bodyMd: string): ManifestPage => ({ id, path: `/p/${id}`, title: id, icon: null, cover: null, bodyMd, firstPublishedAt: "2026-10-01T00:00:00Z", revisedAt: "2026-10-01T00:00:00Z", monetization: null });

describe("backlinks", () => {
  it("finds internal links, including old slug URLs, but not ones inside code", () => {
    const ids = linkedPageIds("[a](/p/aaaaaaaaaa-old-slug) と [外](https://example.com/p/x)\n\n```\n[c](/p/cccccccccc)\n```\n\n`[d](/p/dddddddddd)`");
    expect([...ids]).toEqual(["aaaaaaaaaa"]);
  });

  it("maps each page to the public pages linking to it, ignoring self links and hidden targets", () => {
    const pages = [
      page("aaaaaaaaaa", "[b](/p/bbbbbbbbbb) [self](/p/aaaaaaaaaa) [hidden](/p/zzzzzzzzzz)"),
      page("bbbbbbbbbb", "リンクなし"),
      page("cccccccccc", "[b](/p/bbbbbbbbbb) と、もう一度 [b](/p/bbbbbbbbbb)"),
    ];
    const map = backlinksByPage(pages);
    expect(map.get("bbbbbbbbbb")?.map((p) => p.id)).toEqual(["aaaaaaaaaa", "cccccccccc"]);
    expect(map.has("aaaaaaaaaa")).toBe(false);
    expect(map.has("zzzzzzzzzz")).toBe(false);
  });

  it("agrees with the lighter reader the API uses to warn about links that will break", () => {
    const origin = "https://wiki.example.com";
    const p = "/p/aaaaaaaaaa";
    for (const md of [
      `[a](${p} "題")`,
      `[a](<${p}-old>)`,
      `[\`a\`](${origin}${p}#x)`,
      `[![図](/images/x.png)](${p})`,
      `[a][x]\n\n[x]: ${p}`,
      `(${origin}${p}) と <${origin}${p}>。`,
      `詳しくは ${origin}${p}. つぎ`,
      `\\[a\\](${p})`,
      `> - [a](${p})`,
      `\`\`\`\n[a](${p})\n\`\`\``,
      `~~~~\n~~~\n[a](${p})\n~~~~`,
      `- \`\`\`\n  [a](${p})\n  \`\`\``,
      `\`\`[a](${p}) \` \`\``,
      `[a](https://other.example.com${p})`,
      `[a](${p}b) と ${p}`,
      `<a href="${p}">a</a>`,
    ]) {
      expect([...linkedPageIdsInBody(md, origin)], md).toEqual([...linkedPageIds(md, origin)]);
    }
  });
});
