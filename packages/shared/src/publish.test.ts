import { describe, expect, it } from "vitest";
import { DEFAULT_HOME } from "./home";
import { publicManifestSchema } from "./publish";
import { DEFAULT_THEME } from "./theme";

const page = {
  id: "aaaaaaaaa1",
  path: "/p/aaaaaaaaa1",
  title: "記事",
  icon: null,
  cover: null,
  bodyMd: "本文",
  firstPublishedAt: "2026-10-06T00:00:00.000Z",
  revisedAt: "2026-10-06T00:00:00.000Z",
  monetization: null,
  tags: [{ id: "t1", name: "道の駅" }],
};
const wiki = {
  key: "wiki",
  name: "wiki",
  theme: DEFAULT_THEME,
  home: DEFAULT_HOME,
  gaMeasurementId: null,
  searchConsoleVerification: null,
  adsensePublisherId: null,
  contentHash: "h",
  pages: [page],
  unlisted: [{ key: "k", path: "/u/k/", title: "限定公開", icon: null, cover: null, bodyMd: "", revisedAt: "2026-10-06T00:00:00.000Z" }],
  trees: [{ key: "main", isPrimary: true, nodes: [{ nodeId: "aaaaaaaaa1", pageId: "aaaaaaaaa1", parentNodeId: null, position: "a0" }] }],
  linkPreviews: { "https://example.com/": { title: "Example", description: null, siteName: null } },
  gone: [],
};
const manifest = { generatedAt: "2026-10-09T00:00:00.000Z", contentHash: "all", wikis: [wiki] };

describe("publicManifestSchema", () => {
  it("passes a manifest through unchanged", () => {
    expect(publicManifestSchema.parse(manifest)).toEqual(manifest);
  });

  it("still builds from an older API: missing nullable fields become null, and a missing theme and home fall back to the defaults", () => {
    const { icon: _i, cover: _c, monetization: _m, tags: _t, ...oldPage } = page;
    const { theme: _th, home: _h, contentHash: _ch, linkPreviews: _l, adsensePublisherId: _a, ...oldWiki } = wiki;
    const [read] = publicManifestSchema.parse({ ...manifest, wikis: [{ ...oldWiki, pages: [oldPage] }] }).wikis;
    expect(read).toMatchObject({ theme: DEFAULT_THEME, home: DEFAULT_HOME, adsensePublisherId: null, pages: [{ icon: null, cover: null, monetization: null }] });
    expect(read!.pages[0]!.tags).toBeUndefined();
    expect(read!.linkPreviews).toBeUndefined();
  });

  it("refuses a manifest whose pages, trees or wikis are missing or have another type", () => {
    const withWiki = (patch: Record<string, unknown>) => ({ ...manifest, wikis: [{ ...wiki, ...patch }] });
    const broken: unknown[] = [
      null,
      { error: { code: "unauthorized" } },
      { ...manifest, wikis: {} },
      withWiki({ pages: undefined }),
      withWiki({ pages: [{ ...page, title: undefined }] }),
      withWiki({ pages: [{ ...page, bodyMd: 1 }] }),
      withWiki({ trees: [{ key: "main", isPrimary: true, nodes: null }] }),
      withWiki({ gone: null }),
    ];
    for (const b of broken) expect(publicManifestSchema.safeParse(b).success).toBe(false);
  });
});
