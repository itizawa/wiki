import { childrenByParent, IMAGE_NAME_PATTERN, imageNameFromPath, pageIdOfHref, type ExportPage, type ExportPageList } from "@wiki/shared";
import { strToU8, Zip, ZipDeflate, ZipPassThrough } from "fflate";
import { markdownFileName } from "./export";
import { internalPageIdOf } from "./internalPage";
import { rewriteMarkdownLinks } from "./markdownLinks";

/**
 * wiki 全体を、Markdown と画像の ZIP にする。Worker で作るとメモリと R2 を読める回数の上限に当たりやすいので、ブラウザで組み立てる。
 * ZIP のライブラリごと、書き出すときにだけ読む（`GeneralSettingsPage` が `import()` する）。静的に import しないこと。
 */

/** 画像を同時に取る数 */
const IMAGE_CONCURRENCY = 6;
/** ZIP（ZIP64 でないもの）に入れられる大きさと数。どちらも、目次の分を残しておく */
const ZIP_MAX_BYTES = 4 * 1024 ** 3 - 64 * 1024 ** 2;
const ZIP_MAX_ENTRIES = 65_000;

const IMAGE_DIR = "images";
/** 取れなかった画像の一覧（取れなかったときだけ入れる） */
export const MISSING_IMAGES_FILE = "取れなかった画像.txt";

// ---------------------------------------------------------------------------
// ファイルの置き場所
// ---------------------------------------------------------------------------

/** ページの置き場所。`order` は、同じ親の下での並び（1 から） */
export type ExportPlace = { page: ExportPage; path: string; order: number };

/** ファイルとフォルダの名前（拡張子なし）。`markdownFileName` に、フォルダにしたときと展開したときに困る形の直しを足す。 */
function baseName(title: string): string {
  const base = markdownFileName(title)
    .slice(0, -".md".length)
    // 長さで切ったときに、絵文字が半分だけ残ることがある
    .replace(/[\ud800-\udbff]$/, "")
    // Windows は末尾の「.」と空白を落とす。先頭の「.」は隠しファイルになる
    .replace(/^[\s.]+|[\s.]+$/g, "");
  // Windows で使えない名前（CON など）
  return /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(base) ? `_${base}` : base || "無題";
}

/** 同じ名前とみなす形。大文字と小文字、濁点の持ち方（NFC・NFD）だけの違いは、区別しないファイルシステムがある。 */
const nameKey = (name: string) => name.normalize("NFC").toLowerCase();

/**
 * ツリーの階層をフォルダにして、ページごとの置き場所を決める（`親.md` と `親/子.md`）。返す順は、上の階層から、並びの順。
 * 名前が重なったら、あとのほうの末尾に ID を付ける。ファイルとフォルダの両方の名前で確かめる（`a.md` というページのフォルダと、`a` のファイルもぶつかる）。
 */
export function placePages(pages: readonly ExportPage[]): ExportPlace[] {
  const byId = new Map(pages.map((p) => [p.id, p]));
  const children = childrenByParent(
    pages.map((p) => ({
      nodeId: p.id,
      pageId: p.id,
      // 書き出しの途中で親がゴミ箱に入るなどして、親が無いページは最上位に置く
      parentNodeId: p.parentPageId !== null && byId.has(p.parentPageId) ? p.parentPageId : null,
      position: p.position,
    })),
  );
  const places: ExportPlace[] = [];
  const placed = new Set<string>();
  const placeAll = (siblings: readonly { pageId: string }[], dir: string, used: Set<string>) => {
    const queue = [{ siblings, dir, used }];
    for (const group of queue) {
      for (const [i, { pageId }] of group.siblings.entries()) {
        if (placed.has(pageId)) continue;
        placed.add(pageId);
        const page = byId.get(pageId)!;
        let name = baseName(page.title);
        while (group.used.has(nameKey(name)) || group.used.has(nameKey(`${name}.md`))) name += `-${page.id}`;
        group.used.add(nameKey(name)).add(nameKey(`${name}.md`));
        places.push({ page, path: `${group.dir}${name}.md`, order: i + 1 });
        const under = children.get(pageId);
        if (under) queue.push({ siblings: under, dir: `${group.dir}${name}/`, used: new Set() });
      }
    }
  };
  const top = new Set([IMAGE_DIR, MISSING_IMAGES_FILE].map(nameKey));
  placeAll(children.get(null) ?? [], "", top);
  // 書き出しの途中の移動で、親子が輪になって見えたページも、落とさずに最上位に置く
  for (const p of pages) if (!placed.has(p.id)) placeAll([{ pageId: p.id }], "", top);
  return places;
}

/** ZIP の中のファイルから、別のファイルへの相対パス。Markdown と HTML の行き先にそのまま書けるよう、記号はエンコードする。 */
export function relativePath(from: string, to: string): string {
  const fromDirs = from.split("/").slice(0, -1);
  const target = to.split("/");
  let shared = 0;
  while (shared < fromDirs.length && shared < target.length - 1 && fromDirs[shared] === target[shared]) shared++;
  return [...fromDirs.slice(shared).map(() => ".."), ...target.slice(shared).map(encodeSegment)].join("/");
}

const encodeSegment = (segment: string) =>
  encodeURIComponent(segment).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

// ---------------------------------------------------------------------------
// ファイルの中身
// ---------------------------------------------------------------------------

/** YAML の値。文字は必ず二重引用符で囲む（JSON の文字列は YAML としても読める）。YAML が改行や使えない文字とみなすものも `\u` で書く。 */
function yamlValue(value: string | number | null | readonly string[]): string {
  if (Array.isArray(value)) return `[${value.map((v: string) => yamlValue(v)).join(", ")}]`;
  if (typeof value !== "string") return String(value);
  return JSON.stringify(value).replace(/[\u007f-\u009f\u2028\u2029\ufeff\ufffe\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

/** ファイルの先頭に付ける YAML のフロントマター。カバーは、アップロードした画像なら ZIP の中の相対パス、用意した画像なら値のまま。 */
export function frontMatter({ page, path, order }: ExportPlace): string {
  const cover = page.cover === null ? null : imageNameFromPath(page.cover);
  const fields = {
    id: page.id,
    title: page.title,
    visibility: page.visibility,
    icon: page.icon,
    cover: cover ? relativePath(path, `${IMAGE_DIR}/${cover}`) : page.cover,
    tags: page.tags,
    created_at: page.createdAt,
    updated_at: page.updatedAt,
    first_published_at: page.firstPublishedAt,
    order,
  };
  return `---\n${Object.entries(fields)
    .map(([key, value]) => `${key}: ${yamlValue(value)}\n`)
    .join("")}---\n`;
}

const IMAGE_HREF = new RegExp(`^(https?://[^/?#]+)?/images/(${IMAGE_NAME_PATTERN})(?:[?#].*)?$`, "i");

/**
 * 書き出すファイル（置き場所と中身）と、そこから参照している画像（名前 → 使っているファイル）を作る。
 * `siteOrigin` は、この wiki の公開サイトのオリジン。
 */
export function renderPages(
  places: readonly ExportPlace[],
  siteOrigin: string,
  location?: Pick<Location, "origin" | "host">,
): { files: { path: string; text: string }[]; images: Map<string, string[]> } {
  const byId = new Map(places.map((p) => [p.page.id, p]));
  const images = new Map<string, string[]>();
  const site = siteOrigin.toLowerCase();
  const own = (location ?? globalThis.location)?.origin.toLowerCase();

  const files = places.map((place) => {
    const useImage = (name: string) => {
      const users = images.get(name) ?? [];
      if (users.at(-1) !== place.path) images.set(name, [...users, place.path]);
      return relativePath(place.path, `${IMAGE_DIR}/${name}`);
    };
    const body = rewriteMarkdownLinks(place.page.bodyMd, (href) => {
      const image = IMAGE_HREF.exec(href.trim());
      if (image && (!image[1] || [site, own].includes(image[1].toLowerCase()))) return { href: useImage(image[2]!), label: null };
      const id = pageIdOfHref(href, (origin) => origin === site) ?? internalPageIdOf(href, location);
      const target = id ? byId.get(id) : undefined;
      if (!target) return null;
      const hash = href.includes("#") ? href.trim().slice(href.trim().indexOf("#")) : "";
      return { href: relativePath(place.path, target.path) + hash, label: target.page.title.trim() || "無題" };
    });
    const cover = place.page.cover === null ? null : imageNameFromPath(place.page.cover);
    if (cover) useImage(cover);
    const text = `${frontMatter(place)}${body ? `\n${body}${body.endsWith("\n") ? "" : "\n"}` : ""}`;
    return { path: place.path, text };
  });
  return { files, images };
}

// ---------------------------------------------------------------------------
// 書き出し
// ---------------------------------------------------------------------------

export type ExportProgress = { step: "pages" | "images"; done: number; total: number };
export type ExportResult = { zip: Blob; pages: number; images: number; /** 取れなかった画像の名前 */ missingImages: string[] };

/** 画像を取る。無い・読めないときは null。やめたとき（signal）だけ失敗にする。 */
async function fetchImage(name: string, signal: AbortSignal): Promise<Uint8Array | null> {
  try {
    const res = await fetch(`/images/${name}`, { signal });
    if (!res.ok || !res.headers.get("content-type")?.startsWith("image/")) return null;
    return new Uint8Array(await res.arrayBuffer());
  } catch {
    signal.throwIfAborted();
    return null;
  }
}

/**
 * ページと画像を取り、ZIP にする。ページが1回でも取れなければ、欠けた ZIP を作らずに失敗する。画像は、取れなくても続ける。
 * やめるときは `signal` を中断する（中断の理由で失敗する）。
 */
export async function exportWiki(input: {
  siteOrigin: string;
  signal: AbortSignal;
  loadPages: (cursor: string | null, signal: AbortSignal) => Promise<ExportPageList>;
  onProgress: (progress: ExportProgress) => void;
}): Promise<ExportResult> {
  const { signal, onProgress } = input;
  const pages: ExportPage[] = [];
  let cursor: string | null = null;
  do {
    const list: ExportPageList = await input.loadPages(cursor, signal);
    signal.throwIfAborted();
    pages.push(...list.pages);
    cursor = list.nextCursor;
    // 途中でページが増えても、件数が全体を超えて見えないようにする
    onProgress({ step: "pages", done: pages.length, total: Math.max(list.total, pages.length) });
  } while (cursor);

  const { files, images } = renderPages(placePages(pages), input.siteOrigin);
  const names = [...images.keys()];
  if (files.length + names.length > ZIP_MAX_ENTRIES) throw new Error("ページと画像の数が多すぎて、1つの ZIP に入りません。");

  // できた分から Blob に移し、画像の多い wiki でも、中身をメモリに抱え続けないようにする
  const parts: Blob[] = [];
  let bytes = 0;
  let failure: Error | null = null;
  const zip = new Zip((err, chunk) => {
    if (err) failure ??= err;
    else {
      bytes += chunk.length;
      parts.push(new Blob([chunk as Uint8Array<ArrayBuffer>]));
    }
  });
  const add = (file: ZipDeflate | ZipPassThrough, data: Uint8Array) => {
    if (bytes + data.length > ZIP_MAX_BYTES) throw new Error("画像が多すぎて、1つの ZIP（4GB まで）に入りません。");
    zip.add(file);
    file.push(data, true);
    if (failure) throw failure;
  };

  for (const file of files) add(new ZipDeflate(file.path), strToU8(file.text));

  const missingImages: string[] = [];
  let next = 0;
  let done = 0;
  if (names.length > 0) onProgress({ step: "images", done, total: names.length });
  const worker = async () => {
    while (next < names.length) {
      const name = names[next++]!;
      const data = await fetchImage(name, signal);
      signal.throwIfAborted();
      // 画像はすでに縮めてある形式なので、縮めずに入れる
      if (data) add(new ZipPassThrough(`${IMAGE_DIR}/${name}`), data);
      else missingImages.push(name);
      onProgress({ step: "images", done: ++done, total: names.length });
    }
  };
  try {
    await Promise.all(Array.from({ length: IMAGE_CONCURRENCY }, worker));
  } finally {
    // 失敗したら、ほかの worker にも続きを取らせない
    next = names.length;
  }

  missingImages.sort();
  if (missingImages.length > 0) {
    const lines = missingImages.map((name) => `${name}（使っているページ: ${images.get(name)!.join("、")}）\n`);
    add(new ZipDeflate(MISSING_IMAGES_FILE), strToU8(`取れなかった画像の一覧。この ZIP には入っていません。\n\n${lines.join("")}`));
  }
  zip.end();
  if (failure) throw failure;
  return { zip: new Blob(parts, { type: "application/zip" }), pages: files.length, images: names.length - missingImages.length, missingImages };
}
