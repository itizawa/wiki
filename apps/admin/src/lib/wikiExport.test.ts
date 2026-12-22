import type { ExportPage, ExportPageList } from "@wiki/shared";
import { strFromU8, unzipSync } from "fflate";
import { afterEach, describe, expect, it, vi } from "vitest";
import { exportWiki, frontMatter, MISSING_IMAGES_FILE, placePages, relativePath, renderPages, type ExportProgress } from "./wikiExport";

const SITE = "https://notes.wiki.test";
const ADMIN = { origin: "https://admin.wiki.test", host: "admin.wiki.test" };
const id = (n: number) => `page${String(n).padStart(6, "0")}`;
const image = (n: number, ext = "png") => `${String(n).padStart(24, "a")}.${ext}`;

let serial = 0;
const page = (n: number, title: string, input: Partial<ExportPage> = {}): ExportPage => ({
  id: id(n),
  title,
  bodyMd: "",
  parentPageId: null,
  position: `a${String(serial++).padStart(4, "0")}`,
  visibility: "private",
  icon: null,
  cover: null,
  tags: [],
  createdAt: "2026-10-01T00:00:00.000Z",
  updatedAt: "2026-10-02T00:00:00.000Z",
  firstPublishedAt: null,
  ...input,
});
const paths = (pages: ExportPage[]) => placePages(pages).map((p) => p.path);

afterEach(() => vi.unstubAllGlobals());

describe("ファイルの置き場所", () => {
  it("ツリーの階層をフォルダにする。並びの順に番号を付ける", () => {
    const places = placePages([page(3, "孫", { parentPageId: id(2) }), page(1, "親"), page(4, "弟", { parentPageId: id(1), position: "b" }), page(2, "子", { parentPageId: id(1), position: "a" })]);
    expect(places.map((p) => [p.path, p.order])).toEqual([
      ["親.md", 1],
      ["親/子.md", 1],
      ["親/弟.md", 2],
      ["親/子/孫.md", 1],
    ]);
  });

  it("同じフォルダで重なる名前（大文字と小文字、濁点の持ち方だけの違いも）は、あとのほうに ID を付ける", () => {
    expect(paths([page(1, "メモ"), page(2, "メモ"), page(3, "メモ", { parentPageId: id(1) })])).toEqual(["メモ.md", `メモ-${id(2)}.md`, "メモ/メモ.md"]);
    expect(paths([page(1, "README"), page(2, "readme"), page(3, "a/b"), page(4, "a:b")])).toEqual(["README.md", `readme-${id(2)}.md`, "a-b.md", `a-b-${id(4)}.md`]);
    expect(paths([page(1, "ガ"), page(2, "ガ".normalize("NFD"))])[1]).toContain(id(2));
  });

  it("ファイルとフォルダ、画像の置き場所とも重ならない", () => {
    expect(paths([page(1, "a"), page(2, "a.md"), page(3, "Images"), page(4, MISSING_IMAGES_FILE)])).toEqual([
      "a.md",
      `a.md-${id(2)}.md`,
      `Images-${id(3)}.md`,
      `${MISSING_IMAGES_FILE}-${id(4)}.md`,
    ]);
  });

  it("使えない文字・長いタイトル・無題・ZIP の外へ出る名前を直す", () => {
    expect(paths([page(1, "../../etc/passwd"), page(2, ".."), page(3, " . . "), page(4, ""), page(5, "終わり..."), page(6, "CON")])).toEqual([
      "-..-etc-passwd.md",
      "無題.md",
      `無題-${id(3)}.md`,
      `無題-${id(4)}.md`,
      "終わり.md",
      "_CON.md",
    ]);
    expect(paths([page(1, "あ".repeat(200)), page(2, "あ".repeat(199))])).toEqual([`${"あ".repeat(80)}.md`, `${"あ".repeat(80)}-${id(2)}.md`]);
    // 絵文字を半分に切らない
    expect(paths([page(1, `${"a".repeat(79)}😀`)])).toEqual([`${"a".repeat(79)}.md`]);
  });

  it("親が無いページと、親子が輪になったページも落とさない", () => {
    expect(paths([page(1, "親なし", { parentPageId: id(99) }), page(2, "輪1", { parentPageId: id(3) }), page(3, "輪2", { parentPageId: id(2) })])).toEqual(["親なし.md", "輪1.md", "輪1/輪2.md"]);
  });
});

describe("中身", () => {
  it("相対パスは、フォルダをまたいでたどり、記号をエンコードする", () => {
    expect(relativePath("a.md", "a/b.md")).toBe("a/b.md");
    expect(relativePath("a/b/c.md", "a/d (1).md")).toBe("../d%20%281%29.md");
    expect(relativePath("a/b.md", "images/x.png")).toBe("../images/x.png");
  });

  it("フロントマターの値をエスケープする", () => {
    const [place] = placePages([page(1, '引用符 " と \\ と\n改行: # - [x]\u0085\u2028', { icon: "📘", tags: ["a, b", 'c"]', "yes"], cover: "/covers/ocean.svg", firstPublishedAt: "2026-10-03T00:00:00.000Z" })]);
    expect(frontMatter(place!)).toBe(
      [
        "---",
        `id: "${id(1)}"`,
        'title: "引用符 \\" と \\\\ と\\n改行: # - [x]\\u0085\\u2028"',
        'visibility: "private"',
        'icon: "📘"',
        'cover: "/covers/ocean.svg"',
        'tags: ["a, b", "c\\"]", "yes"]',
        'created_at: "2026-10-01T00:00:00.000Z"',
        'updated_at: "2026-10-02T00:00:00.000Z"',
        'first_published_at: "2026-10-03T00:00:00.000Z"',
        "order: 1",
        "---",
        "",
      ].join("\n"),
    );
    expect(frontMatter(placePages([page(1, "x")])[0]!)).toContain("icon: null\ncover: null\ntags: []\n");
  });

  it("画像とページへのリンクを相対パスにし、書き出していないページ・コードの中・独自の記法は変えない", () => {
    const body = [
      `![絵](/images/${image(1)}) ![外](https://example.com/images/${image(9)})`,
      `[子](/p/${id(2)}#見出し) [公開](${SITE}/p/${id(2)}) [編集](/w/notes/pages/${id(2)})`,
      `${SITE}/p/${id(2)}`,
      `[無い](/p/${id(99)}) [よその](https://example.com/p/${id(2)}) \`/images/${image(8)}\` \`[c](/p/${id(2)})\``,
      `\`\`\`\n![c](/images/${image(7)})\n\`\`\``,
      `@tile link=/p/${id(2)}`,
      "@children",
    ].join("\n\n");
    const { files, images } = renderPages(
      placePages([page(1, "親", { bodyMd: body }), page(2, "子 (1)", { parentPageId: id(1), bodyMd: `[親](/p/${id(1)})\n`, cover: `/images/${image(2, "webp")}` })]),
      SITE,
      ADMIN,
    );
    const child = "%E8%A6%AA/%E5%AD%90%20%281%29.md";
    expect(files[0]!.text.split("---\n\n")[1]).toBe(
      [
        `![絵](images/${image(1)}) ![外](https://example.com/images/${image(9)})`,
        `[子](${child}#見出し) [公開](${child}) [編集](${child})`,
        `[子 (1)](${child})`,
        `[無い](/p/${id(99)}) [よその](https://example.com/p/${id(2)}) \`/images/${image(8)}\` \`[c](/p/${id(2)})\``,
        `\`\`\`\n![c](/images/${image(7)})\n\`\`\``,
        `@tile link=/p/${id(2)}`,
        "@children\n",
      ].join("\n\n"),
    );
    expect(files[1]!.text).toContain(`cover: "../images/${image(2, "webp")}"`);
    expect(files[1]!.text).toMatch(/\n\n\[親\]\(\.\.\/%E8%A6%AA\.md\)\n$/);
    expect([...images]).toEqual([
      [image(1), ["親.md"]],
      [image(2, "webp"), ["親/子 (1).md"]],
    ]);
  });
});

describe("書き出し", () => {
  const lists = (...groups: ExportPage[][]) => {
    const total = groups.flat().length;
    return async (cursor: string | null): Promise<ExportPageList> => {
      const at = Number(cursor ?? 0);
      return { pages: groups[at]!, total, nextCursor: at + 1 < groups.length ? String(at + 1) : null };
    };
  };
  const png = () => new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/png" } });
  const run = (loadPages: Parameters<typeof exportWiki>[0]["loadPages"], signal = new AbortController().signal) => {
    const progress: ExportProgress[] = [];
    return { progress, result: exportWiki({ siteOrigin: SITE, signal, loadPages, onProgress: (p) => progress.push(p) }) };
  };

  it("続きまで取り、画像ごと ZIP にする。画像を同時に取る数を絞る", async () => {
    let running = 0;
    let most = 0;
    vi.stubGlobal("fetch", async () => {
      most = Math.max(most, ++running);
      await new Promise((r) => setTimeout(r, 1));
      running--;
      return png();
    });
    const many = Array.from({ length: 500 }, (_, i) => `![](/images/${image(i)})`).join("\n");
    const { progress, result } = run(lists([page(1, "一", { bodyMd: many })], [page(2, "二", { bodyMd: `![](/images/${image(0)})` })]));
    const { zip, ...rest } = await result;
    expect(rest).toEqual({ pages: 2, images: 500, missingImages: [] });
    const files = unzipSync(new Uint8Array(await zip.arrayBuffer()));
    expect(Object.keys(files)).toHaveLength(502);
    expect(files[`images/${image(499)}`]).toEqual(new Uint8Array([1, 2, 3]));
    expect(strFromU8(files["二.md"]!)).toContain(`![](images/${image(0)})`);
    expect(most).toBe(6);
    expect(progress[0]).toEqual({ step: "pages", done: 1, total: 2 });
    expect(progress.at(-1)).toEqual({ step: "images", done: 500, total: 500 });
  });

  it("取れなかった画像があっても続け、名前を返し、ZIP にも一覧を入れる", async () => {
    vi.stubGlobal("fetch", async (url: string) => {
      if (url.includes(image(1))) return new Response("", { status: 404 });
      if (url.includes(image(2))) throw new TypeError("Failed to fetch");
      return png();
    });
    const { result } = run(lists([page(1, "一", { bodyMd: [1, 2, 3].map((n) => `![](/images/${image(n)})`).join(" ") })]));
    const { zip, images, missingImages } = await result;
    expect(images).toBe(1);
    expect(missingImages).toEqual([image(1), image(2)]);
    const files = unzipSync(new Uint8Array(await zip.arrayBuffer()));
    expect(Object.keys(files).sort()).toEqual([`images/${image(3)}`, "一.md", MISSING_IMAGES_FILE].sort());
    expect(strFromU8(files[MISSING_IMAGES_FILE]!)).toContain(`${image(1)}（使っているページ: 一.md）`);
  });

  it("ページが途中で取れなければ、ZIP を作らずに失敗する", async () => {
    const first = lists([page(1, "一")], [page(2, "二")]);
    const { result } = run(async (cursor) => {
      if (cursor) throw new Error("通信が切れました");
      return first(cursor);
    });
    await expect(result).rejects.toThrow("通信が切れました");
  });

  it("やめたら、画像を取るのもやめて失敗する", async () => {
    const abort = new AbortController();
    let calls = 0;
    vi.stubGlobal("fetch", async (_: string, init: RequestInit) => {
      if (++calls === 3) abort.abort();
      init.signal!.throwIfAborted();
      return png();
    });
    const { result } = run(lists([page(1, "一", { bodyMd: Array.from({ length: 50 }, (_, i) => `![](/images/${image(i)})`).join(" ") })]), abort.signal);
    await expect(result).rejects.toMatchObject({ name: "AbortError" });
    expect(calls).toBeLessThan(15);
  });
});
