import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setup, W } from "./harness";

let ctx: Awaited<ReturnType<typeof setup>>;
beforeEach(async () => {
  ctx = await setup();
});
afterEach(() => ctx.close());

type Page = { id: string; headVersionId: string };

async function newPage(title: string, bodyMd = "", parentPageId?: string, base = W): Promise<Page> {
  const res = await ctx.call("POST", `${base}/pages`, { title, bodyMd, parentPageId });
  expect(res.status).toBe(201);
  return res.body;
}

async function publish(page: Page, visibility = "public") {
  const res = await ctx.call("POST", `${W}/pages/${page.id}/publish`, { versionId: page.headVersionId, visibility });
  expect(res.status).toBe(200);
  return page;
}

const published = async (title: string, bodyMd = "", parentPageId?: string, visibility = "public") =>
  publish(await newPage(title, bodyMd, parentPageId), visibility);

const save = async (page: Page, title: string, bodyMd: string) =>
  expect((await ctx.call("PUT", `${W}/pages/${page.id}`, { baseVersionId: page.headVersionId, title, bodyMd })).status).toBe(200);

const link = (page: Page) => `[x](/p/${page.id})`;

async function backlinks(page: Page) {
  const res = await ctx.call("GET", `${W}/pages/${page.id}/backlinks`);
  expect(res.status).toBe(200);
  return res.body.pages;
}

async function impact(page: Page, query = "") {
  const res = await ctx.call("GET", `${W}/pages/${page.id}/link-impact${query}`);
  expect(res.status).toBe(200);
  return { titles: res.body.pages.map((p: { title: string }) => p.title), home: res.body.home };
}

describe("backlinks", () => {
  it("lists the live pages linking to the page, with their visibility", async () => {
    const target = await newPage("先");
    const a = await published("A", link(target));
    const b = await newPage("B", `@tile link=/p/${target.id} 名前`);
    const trashed = await newPage("ゴミ箱", link(target));
    await ctx.call("DELETE", `${W}/pages/${trashed.id}`);
    await save(target, "先", `自分 ${link(target)}`);
    await newPage("関係ない");

    expect(await backlinks(target)).toEqual([
      { id: a.id, title: "A", icon: null, visibility: "public" },
      { id: b.id, title: "B", icon: null, visibility: "private" },
    ]);
  });

  it("is readable by editors, and 404 for pages in the trash or another wiki", async () => {
    expect((await ctx.call("POST", "/admin/wikis", { key: "notes", name: "ノート" })).status).toBe(201);
    const other = await newPage("別の wiki", "", undefined, "/admin/w/notes");
    const target = await newPage("先");
    await newPage("別の wiki から", link(target), undefined, "/admin/w/notes");
    const trashed = await newPage("ゴミ箱");
    await ctx.call("DELETE", `${W}/pages/${trashed.id}`);

    expect(await backlinks(target)).toEqual([]);
    const editor = await ctx.addUser("editor@example.com", { wiki: "editor" });
    for (const path of ["backlinks", "link-impact"]) {
      expect((await editor.call("GET", `${W}/pages/${target.id}/${path}`)).status).toBe(200);
      expect((await ctx.call("GET", `${W}/pages/${other.id}/${path}`)).status).toBe(404);
      expect((await ctx.call("GET", `${W}/pages/${trashed.id}/${path}`)).status).toBe(404);
    }
  });
});

describe("link impact", () => {
  it("reads the published versions, not the latest ones", async () => {
    const target = await published("先");
    const removedInHead = await published("最新の版で消した", link(target));
    await save(removedInHead, "最新の版で消した", "");
    const addedInHead = await published("最新の版で足した");
    await save(addedInHead, "最新の版で足した", link(target));
    await published("限定公開", `@tile link=/p/${target.id}`, undefined, "unlisted");
    await newPage("非公開", link(target));
    await published("コードの中", `\`/p/${target.id}\`\n\n\`\`\`\n${link(target)}\n\`\`\``);
    await published("自分のオリジン", `http://wiki.site.test/p/${target.id} と https://wiki.site.test/p/${target.id}`);
    await published("別のオリジン", `[x](https://example.com/p/${target.id})`);

    expect((await impact(target)).titles.sort()).toEqual(["自分のオリジン", "限定公開", "最新の版で消した"].sort());
  });

  it("counts only links to pages that are public now", async () => {
    const unlisted = await published("限定公開", "", undefined, "unlisted");
    const draft = await newPage("非公開");
    await published("リンク元", `${link(unlisted)} ${link(draft)}`);
    expect(await impact(unlisted)).toEqual({ titles: [], home: false });
    expect(await impact(draft)).toEqual({ titles: [], home: false });
  });

  it("with descendants, counts links to them and leaves out the pages that go private together", async () => {
    const parent = await published("親");
    const child = await published("子", link(parent), parent.id);
    await published("外", link(child));

    expect((await impact(parent)).titles).toEqual(["子"]);
    expect((await impact(parent, "?descendants=true")).titles).toEqual(["外"]);
    // 限定公開に狭めるときは、配下のページも URL を知る人に見え続け、親へのリンクが文字だけになる
    expect((await impact(parent, "?descendants=true&to=unlisted")).titles).toEqual(["外", "子"]);
    expect((await ctx.call("GET", `${W}/pages/${parent.id}/link-impact?to=public`)).status).toBe(400);
  });

  it("ignores a page's links to itself", async () => {
    const page = await newPage("自分");
    await save(page, "自分", link(page));
    const { body } = await ctx.call("GET", `${W}/pages/${page.id}`);
    await publish(body);
    expect((await impact(page, "?to=unlisted")).titles).toEqual([]);
  });

  it("reads every linking page across batches", async () => {
    const target = await published("先");
    for (let i = 0; i < 21; i++) await published(`元${i}`, link(target));
    expect((await impact(target)).titles).toHaveLength(21);
  });

  it("counts links from the top page's free text while it is shown", async () => {
    const target = await published("先");
    const latest = { id: "a", kind: "latest", col: 1, row: 1, colSpan: 12, rowSpan: 1, limit: null };
    const setHome = async (blocks: unknown) =>
      expect((await ctx.call("PUT", `${W}/home`, { introMd: link(target), blocks })).status).toBe(200);
    expect((await impact(target)).home).toBe(false);
    await setHome(null);
    expect(await impact(target)).toEqual({ titles: [], home: true });
    await setHome([latest]);
    expect((await impact(target)).home).toBe(false);
  });
});
