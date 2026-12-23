import { auditSentenceText, type AuditLogEntry, type ManifestPage } from "@wiki/shared";
import { afterEach, describe, expect, it } from "vitest";
import { buildManifest, publicContentHash } from "../publishing/manifest";
import { markBuildTriggered, requestBuild } from "../publishing/builds";
import { deleteTag, renameTag } from "../tags/service";
import { attachTagAndEnqueue } from "../workflows/enqueue";
import { setup, W, wikiManifest } from "./harness";

let ctx: Awaited<ReturnType<typeof setup>>;
afterEach(async () => {
  await ctx?.close();
  ctx = undefined as unknown as typeof ctx;
});

const N = "/admin/w/notes";
const ACTOR = { type: "system", label: "テスト" } as const;

async function newPage(title: string, visibility: "public" | "unlisted" | null = "public", base = W): Promise<string> {
  const made = await ctx.call("POST", `${base}/pages`, { title, bodyMd: `${title}の本文` });
  expect(made.status).toBe(201);
  if (visibility) expect((await ctx.call("POST", `${base}/pages/${made.body.id}/publish`, { versionId: made.body.headVersionId, visibility })).status).toBe(200);
  return made.body.id;
}

async function newTag(name: string, isPublic = false, base = W): Promise<string> {
  const made = await ctx.call("POST", `${base}/tags`, { name });
  expect(made.status).toBe(201);
  expect(made.body.isPublic).toBe(false);
  if (isPublic) expect((await ctx.call("PATCH", `${base}/tags/${made.body.id}`, { isPublic: true })).body.isPublic).toBe(true);
  return made.body.id;
}

const attach = async (page: string, tag: string, base = W) => expect((await ctx.call("PUT", `${base}/pages/${page}/tags/${tag}`)).status).toBe(200);
const detach = async (page: string, tag: string) => expect((await ctx.call("DELETE", `${W}/pages/${page}/tags/${tag}`)).status).toBe(200);
const patch = (tag: string, body: unknown) => ctx.call("PATCH", `${W}/tags/${tag}`, body);
const exported = async () => (await ctx.app.request("/export/public", { headers: { authorization: "Bearer export-token" } })).text();
const tagsOf = (pages: ManifestPage[], id: string) => pages.find((p) => p.id === id)!.tags!.map((t) => t.name);

/** 溜まったイベントの種類を返して、空にする */
async function takeEvents(): Promise<[string, string | null][]> {
  const { rows } = await ctx.client.query<{ kind: string; page_id: string | null }>("select kind, page_id from publish_events order by id");
  await ctx.client.query("delete from publish_events");
  return rows.map((r) => [r.kind, r.page_id]);
}

describe("公開するタグ：公開用のデータ", () => {
  it("公開するタグだけを、ID と名前で公開ページに入れる。公開しないタグは名前も ID も出ない", async () => {
    ctx = await setup();
    const page = await newPage("記事");
    const [open, hidden] = [await newTag("設計", true), await newTag("ひみつの工程")];
    await attach(page, open);
    await attach(page, hidden);

    const text = await exported();
    expect(text).not.toContain("ひみつの工程");
    expect(text).not.toContain(hidden);
    expect((await wikiManifest(ctx.db)).pages[0]!.tags).toEqual([{ id: open, name: "設計" }]);

    // 公開しないに戻すと、また出なくなる
    expect((await patch(open, { isPublic: false })).body.isPublic).toBe(false);
    expect(await exported()).not.toContain("設計");
    expect((await wikiManifest(ctx.db)).pages[0]!.tags).toEqual([]);
  });

  it("限定公開・非公開・ゴミ箱のページのタグは入れず、公開ページの数にも数えない", async () => {
    ctx = await setup();
    const shown = await newPage("公開");
    const pages = [shown, await newPage("限定", "unlisted"), await newPage("下書き", null), await newPage("捨てた")];
    const everywhere = await newTag("どこでも", true);
    const notPublic = await newTag("公開に無い", true);
    for (const p of pages) await attach(p, everywhere);
    for (const p of pages.slice(1)) await attach(p, notPublic);
    await ctx.call("DELETE", `${W}/pages/${pages[3]}`);

    const wiki = await wikiManifest(ctx.db);
    expect(wiki.pages.map((p) => p.id)).toEqual([shown]);
    expect(tagsOf(wiki.pages, shown)).toEqual(["どこでも"]);
    expect(wiki.unlisted).toHaveLength(1);
    expect(wiki.unlisted[0]).not.toHaveProperty("tags");
    expect(await exported()).not.toContain("公開に無い");
    const list = (await ctx.call("GET", `${W}/tags`)).body.tags;
    expect(list.map((t: any) => [t.name, t.pageCount, t.publicPageCount])).toEqual([
      ["どこでも", 3, 1],
      ["公開に無い", 2, 0],
    ]);
  });

  it("別の wiki のタグが混ざらない", async () => {
    ctx = await setup();
    expect((await ctx.call("POST", "/admin/wikis", { key: "notes", name: "開発ノート" })).status).toBe(201);
    const [page, note] = [await newPage("記事"), await newPage("ノート", "public", N)];
    await attach(page, await newTag("共通", true));
    await attach(note, await newTag("ノートだけ", true, N), N);
    // 同じ名前でも、公開するかは wiki ごと
    await attach(note, await newTag("共通", false, N), N);

    expect(tagsOf((await wikiManifest(ctx.db)).pages, page)).toEqual(["共通"]);
    expect(tagsOf((await wikiManifest(ctx.db, "notes")).pages, note)).toEqual(["ノートだけ"]);
  });

  it("contentHash は、公開するタグの変更で変わり、公開しないタグでは変わらない。本文を読まなくても同じになる", async () => {
    ctx = await setup();
    const page = await newPage("記事");
    const [open, hidden] = [await newTag("設計", true), await newTag("工程")];
    const hash = async () => {
      const full = (await buildManifest(ctx.db)).contentHash;
      expect(await publicContentHash(ctx.db)).toBe(full);
      return full;
    };
    const seen = [await hash()];
    const changes = async (run: () => Promise<unknown>) => {
      await run();
      const next = await hash();
      expect(next).not.toBe(seen.at(-1));
      seen.push(next);
    };
    await attach(page, hidden);
    await patch(hidden, { name: "工程2" });
    expect(await hash()).toBe(seen[0]);
    await changes(() => attach(page, open));
    await changes(() => patch(open, { name: "設計メモ" }));
    await changes(() => patch(hidden, { isPublic: true }));
    await changes(() => detach(page, hidden));
    await changes(() => ctx.call("DELETE", `${W}/tags/${open}`));
    // 何も付いていない状態に戻った
    expect(seen.at(-1)).toBe(seen[0]);
  });
});

describe("公開するタグ：ビルドのもとになる記録", () => {
  it("公開中のページに付いた公開するタグの、付け外し・名前・切り替え・削除で残す", async () => {
    ctx = await setup();
    const page = await newPage("記事");
    const tag = await newTag("設計");
    await takeEvents();

    await attach(page, tag);
    expect(await takeEvents()).toEqual([]);
    await patch(tag, { isPublic: true });
    expect(await takeEvents()).toEqual([["tag_visibility", null]]);
    await patch(tag, { name: "設計メモ" });
    expect(await takeEvents()).toEqual([["tag_rename", null]]);
    await detach(page, tag);
    expect(await takeEvents()).toEqual([["page_tag", page]]);
    await attach(page, tag);
    expect(await takeEvents()).toEqual([["page_tag", page]]);
    await patch(tag, { isPublic: false });
    expect(await takeEvents()).toEqual([["tag_visibility", null]]);
    await patch(tag, { isPublic: true });
    await takeEvents();
    expect((await ctx.call("DELETE", `${W}/tags/${tag}`)).status).toBe(204);
    expect(await takeEvents()).toEqual([["tag_delete", null]]);
  });

  it("公開しないタグの操作、公開中のページに付いていないタグの操作、何も変わらない操作では残さない", async () => {
    ctx = await setup();
    const page = await newPage("記事");
    const [unlisted, draft] = [await newPage("限定", "unlisted"), await newPage("下書き", null)];
    const hidden = await newTag("工程");
    const open = await newTag("設計", true);
    await takeEvents();

    await attach(page, hidden);
    await patch(hidden, { name: "工程2" });
    await detach(page, hidden);
    await attach(page, hidden);
    await ctx.call("DELETE", `${W}/tags/${hidden}`);

    for (const p of [unlisted, draft]) await attach(p, open);
    await patch(open, { name: "設計2" });
    await patch(open, { isPublic: false });
    await patch(open, { isPublic: true });
    await detach(draft, open);
    await ctx.call("DELETE", `${W}/tags/${open}`);
    expect(await takeEvents()).toEqual([]);

    const same = await newTag("同じ", true);
    await attach(page, same);
    await takeEvents();
    await attach(page, same);
    await patch(same, { name: "同じ", isPublic: true });
    expect(await takeEvents()).toEqual([]);
  });

  it("管理画面を通らない操作（MCP・ワークフローが使う関数）でも残す", async () => {
    ctx = await setup();
    const page = await newPage("記事");
    const tag = await newTag("設計", true);
    await takeEvents();
    const [wiki] = (await ctx.client.query<{ id: string }>("select id from wikis where key = 'wiki'")).rows;
    await ctx.db.transaction((tx) => attachTagAndEnqueue(tx, wiki!.id, page, tag, ACTOR));
    await ctx.db.transaction((tx) => renameTag(tx, wiki!.id, tag, "設計2", ACTOR));
    await ctx.db.transaction((tx) => deleteTag(tx, wiki!.id, tag, ACTOR));
    expect((await takeEvents()).map(([kind]) => kind)).toEqual(["page_tag", "tag_rename", "tag_delete"]);
  });

  it("公開するタグを変えると、ビルドが unchanged で省かれない", async () => {
    ctx = await setup();
    const page = await newPage("記事");
    const tag = await newTag("設計");
    await attach(page, tag);
    let now = Date.now();
    const build = () => requestBuild(ctx.db, { now: new Date((now += 1_000_000)) });
    const first = await build();
    if (first.trigger) await markBuildTriggered(ctx.db, first.buildId);
    expect(await build()).toEqual({ trigger: false, reason: "no_changes" });
    await patch(tag, { isPublic: true });
    expect((await build()).trigger).toBe(true);
  });
});

describe("公開するタグ：切り替え", () => {
  it("管理者だけが切り替えられ、監査ログに残る", async () => {
    ctx = await setup();
    const editor = await ctx.addUser("editor@example.com", { wiki: "editor" });
    const tag = await newTag("設計");
    expect((await editor.call("PATCH", `${W}/tags/${tag}`, { isPublic: true })).status).toBe(403);
    expect((await editor.call("GET", `${W}/tags`)).body.tags[0].isPublic).toBe(false);
    expect((await patch(tag, {})).status).toBe(400);

    expect((await patch(tag, { isPublic: true })).body).toMatchObject({ id: tag, name: "設計", isPublic: true });
    await patch(tag, { isPublic: true });
    await patch(tag, { isPublic: false });
    const logs = (await ctx.call("GET", `${W}/audit-logs?category=settings`)).body.entries as AuditLogEntry[];
    expect(logs.reverse().filter((e) => e.action === "tag_visibility").map(auditSentenceText)).toEqual([
      "タグ 「設計」 を公開サイトに出すようにしました",
      "タグ 「設計」 を公開サイトに出さないようにしました",
    ]);
  });
});
