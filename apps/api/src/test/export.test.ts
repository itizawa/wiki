import { auditSentenceText, type AuditLogEntry, type ExportPage, type ExportPageList } from "@wiki/shared";
import { afterEach, describe, expect, it } from "vitest";
import { setup, W } from "./harness";

let ctx: Awaited<ReturnType<typeof setup>>;
afterEach(() => ctx?.close());

const create = async (title: string, input: Record<string, unknown> = {}, base = W) => {
  const res = await ctx.call("POST", `${base}/pages`, { title, ...input });
  expect(res.status).toBe(201);
  return res.body.id as string;
};

/** 続きが無くなるまで取る。 */
async function walk(limit: number): Promise<{ pages: ExportPage[]; calls: number }> {
  const pages: ExportPage[] = [];
  let cursor: string | null = null;
  let calls = 0;
  do {
    const res: { status: number; body: ExportPageList } = await ctx.call("GET", `${W}/export/pages?limit=${limit}${cursor ? `&cursor=${cursor}` : ""}`);
    expect(res.status).toBe(200);
    expect(res.body.pages.length).toBeLessThanOrEqual(limit);
    pages.push(...res.body.pages);
    cursor = res.body.nextCursor;
    calls++;
  } while (cursor);
  return { pages, calls };
}

const exportLogs = async (): Promise<AuditLogEntry[]> =>
  (await ctx.call("GET", `${W}/audit-logs`)).body.entries.filter((e: AuditLogEntry) => e.action === "wiki_export");

describe("wiki の書き出し（GET /export/pages）", () => {
  it("管理者だけが取れる。編集者は 403、メンバーでない人は 404、ログインしていなければ 401", async () => {
    ctx = await setup();
    const admin = await ctx.addUser("admin-member@example.com", { wiki: "admin" });
    const editor = await ctx.addUser("editor@example.com", { wiki: "editor" });
    await ctx.call("POST", "/admin/wikis", { key: "other", name: "別の wiki" });
    const outsider = await ctx.addUser("outsider@example.com", { other: "admin" });

    expect((await admin.call("GET", `${W}/export/pages`)).status).toBe(200);
    expect((await editor.call("GET", `${W}/export/pages`)).status).toBe(403);
    expect((await outsider.call("GET", `${W}/export/pages`)).status).toBe(404);
    expect((await (await ctx.callAs(null))("GET", `${W}/export/pages`)).status).toBe(401);
    // 断った分は、監査ログに残さない
    expect(await exportLogs()).toHaveLength(1);
  });

  it("本文・親と並び・公開範囲・アイコン・カバー・タグ・日時を返し、限定公開の URL の値は返さない", async () => {
    ctx = await setup();
    const parent = await create("親", { bodyMd: "親の本文", icon: "📘", cover: "/covers/ocean.svg" });
    const child = await create("子", { bodyMd: "古い本文", parentPageId: parent });
    const sibling = await create("弟", { parentPageId: parent });
    const { headVersionId } = (await ctx.call("GET", `${W}/pages/${child}`)).body;
    expect((await ctx.call("PUT", `${W}/pages/${child}`, { baseVersionId: headVersionId, title: "子", bodyMd: "新しい本文" })).status).toBe(200);
    for (const name of ["設計", "メモ"]) {
      const tag = (await ctx.call("POST", `${W}/tags`, { name })).body;
      await ctx.call("PUT", `${W}/pages/${child}/tags/${tag.id}`);
    }
    await ctx.client.query(`update pages set visibility = 'unlisted', unlisted_key = 'secret-unlisted-key' where id = $1`, [parent]);

    const res = await ctx.call("GET", `${W}/export/pages`);
    expect(res.body).toMatchObject({ total: 3, nextCursor: null });
    const byId = new Map(res.body.pages.map((p: ExportPage) => [p.id, p])) as Map<string, ExportPage>;
    expect(byId.get(parent)).toEqual({
      id: parent,
      title: "親",
      bodyMd: "親の本文",
      parentPageId: null,
      position: expect.any(String),
      visibility: "unlisted",
      icon: "📘",
      cover: "/covers/ocean.svg",
      tags: [],
      createdAt: expect.stringMatching(/Z$/),
      updatedAt: expect.stringMatching(/Z$/),
      firstPublishedAt: null,
    });
    expect(byId.get(child)).toMatchObject({ bodyMd: "新しい本文", parentPageId: parent });
    expect([...byId.get(child)!.tags].sort()).toEqual(["メモ", "設計"]);
    expect(byId.get(child)!.position < byId.get(sibling)!.position).toBe(true);
    expect(JSON.stringify(res.body)).not.toContain("secret-unlisted-key");
  });

  it("別の wiki のページと、ゴミ箱のページは入らない", async () => {
    ctx = await setup();
    const kept = await create("残すページ");
    const trashed = await create("捨てるページ");
    await ctx.call("DELETE", `${W}/pages/${trashed}`);
    await ctx.call("POST", "/admin/wikis", { key: "other", name: "別の wiki" });
    await create("別の wiki のページ", {}, "/admin/w/other");

    const res = await ctx.call("GET", `${W}/export/pages`);
    expect(res.body.pages.map((p: ExportPage) => p.id)).toEqual([kept]);
    expect(res.body.total).toBe(1);
  });

  it("続きから全件を重なりなく取れる。途中で保存されたページがあっても同じ", async () => {
    ctx = await setup();
    const created: string[] = [];
    for (let i = 0; i < 11; i++) created.push(await create(`page ${i}`));
    const { pages, calls } = await walk(4);
    expect(calls).toBe(3);
    expect(pages.map((p) => p.id)).toEqual([...created].sort());

    const first = (await ctx.call("GET", `${W}/export/pages?limit=4`)).body;
    await ctx.client.query(`update pages set updated_at = now()`);
    const second = (await ctx.call("GET", `${W}/export/pages?limit=50&cursor=${first.nextCursor}`)).body;
    expect([...first.pages, ...second.pages].map((p: ExportPage) => p.id)).toEqual([...created].sort());
  });

  it("壊れたカーソルは 400 にする", async () => {
    ctx = await setup();
    const res = await ctx.call("GET", `${W}/export/pages?cursor=${encodeURIComponent("'; drop")}`);
    expect(res).toMatchObject({ status: 400, body: { error: { code: "invalid_cursor" } } });
  });

  it("監査ログは、始めたときに1件だけ残す（続きを取っても増えない）", async () => {
    ctx = await setup();
    for (let i = 0; i < 5; i++) await create(`page ${i}`);
    expect((await walk(2)).calls).toBe(3);
    const logs = await exportLogs();
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ category: "wiki", actor: { label: "オーナー" }, target: { type: "wiki" } });
    expect(auditSentenceText(logs[0]!)).toMatch(/^wiki 「.+」 のエクスポートを始めました$/);
  });
});
