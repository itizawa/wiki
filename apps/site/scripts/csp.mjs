// ビルドのあと（astro build と Pagefind のあと）に、ページのスクリプトを絞る CSP（script-src）を1つのファイルにまとめる。
// - Astro（astro.config.mjs の security.csp）は、/_astro/* のスクリプト・島の読み込み・import map と、Base.astro が足す埋め込みの
//   スクリプトのハッシュを数え、ページの <meta http-equiv="content-security-policy"> に書く。CSP はヘッダーで出す（frame-ancestors は
//   meta では効かない）ので、ここで meta を取り除き、script-src だけを dist/csp-script-src.txt に書く。
//   Worker（worker/index.ts）と _headers（scripts/layout.mjs）が、ほかの絞り込みと合わせて Content-Security-Policy のヘッダーにする
// - 検索の Pagefind（/pagefind/pagefind.js）は Astro のあとで作られるので、Astro は数えていない。'strict-dynamic' のもとでは
//   import() で読むスクリプトにもハッシュが要るので、ここで pagefind.js のハッシュを script-src と import map（integrity）に足す
// - どのページの script-src も import map も同じであることを確かめる（ページごとに違うと、1つのファイルでは表せない）
import { createHash } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** CSP の script-src を書き出すファイル（ビルド結果の直下）。wiki のディレクトリの外なので、ブラウザからは開けない */
export const CSP_FILE = "csp-script-src.txt";
/** 検索（Search.tsx）が import() で読む Pagefind のスクリプト。wiki ごとのディレクトリにあり、中身はどの wiki でも同じ */
const PAGEFIND_JS = "/pagefind/pagefind.js";

const CSP_META = /<meta http-equiv="content-security-policy" content="([^"]*)">/g;
const IMPORT_MAP = /<script type="importmap">([\s\S]*?)<\/script>/g;

/** CSP の hash-source（引用符つき） */
export const cspHash = (/** @type {string | Buffer} */ content) => `'sha256-${createHash("sha256").update(content).digest("base64")}'`;

/** CSP から script-src の指示だけを取り出す（style-src などは捨てる）。 @param {string} policy */
export function scriptSrcOf(policy) {
  const directive = policy
    .split(";")
    .map((d) => d.trim().replace(/\s+/g, " "))
    .find((d) => d.startsWith("script-src "));
  if (!directive) throw new Error(`csp: no script-src in ${policy}`);
  return directive;
}

/** @param {string} value */
const decodeAttribute = (value) => value.replaceAll("&#39;", "'").replaceAll("&quot;", '"').replaceAll("&amp;", "&");

/**
 * @param {string} dist ビルド結果のディレクトリ
 * @param {string[]} wikis wiki の key（それぞれのディレクトリに Pagefind の索引がある）
 */
export async function writeCsp(dist, wikis) {
  /** @type {{ path: string, html: string }[]} */
  const pages = [];
  for (const entry of await readdir(dist, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".html")) continue;
    const path = join(entry.parentPath, entry.name);
    pages.push({ path, html: await readFile(path, "utf8") });
  }
  if (pages.length === 0) throw new Error(`csp: no pages in ${dist}`);

  /** @param {(page: { path: string, html: string }) => string} pick @param {string} what */
  const same = (pick, what) => {
    /** @type {Map<string, string[]>} */
    const found = new Map();
    for (const page of pages) found.set(pick(page), [...(found.get(pick(page)) ?? []), page.path]);
    if (found.size !== 1) {
      const list = [...found].map(([value, paths]) => `  ${value}\n    ${paths.slice(0, 3).join(", ")}`).join("\n");
      throw new Error(`csp: every page must have the same ${what} (found ${found.size}):\n${list}`);
    }
    return /** @type {string} */ ([...found.keys()][0]);
  };
  const scriptSrc = same(({ path, html }) => {
    const metas = [...html.matchAll(CSP_META)];
    if (metas.length !== 1) throw new Error(`csp: ${path} has ${metas.length} CSP meta tags (expected 1)`);
    return scriptSrcOf(decodeAttribute(metas[0]?.[1] ?? ""));
  }, "script-src");
  const importMap = same(({ path, html }) => {
    const maps = [...html.matchAll(IMPORT_MAP)];
    if (maps.length !== 1) throw new Error(`csp: ${path} has ${maps.length} import maps (expected 1)`);
    return maps[0]?.[1] ?? "";
  }, "import map");
  if (!scriptSrc.includes(cspHash(importMap))) throw new Error("csp: the import map's hash is not in script-src");

  // Pagefind：どの wiki でも同じ中身であることを確かめ、そのハッシュを import map と script-src に足す
  const pagefindHashes = new Set(await Promise.all(wikis.map(async (key) => cspHash(await readFile(join(dist, key, PAGEFIND_JS))))));
  if (pagefindHashes.size !== 1) throw new Error(`csp: ${PAGEFIND_JS} differs between wikis`);
  const pagefindHash = /** @type {string} */ ([...pagefindHashes][0]);
  const map = JSON.parse(importMap);
  map.integrity[PAGEFIND_JS] = pagefindHash.slice(1, -1);
  const nextImportMap = JSON.stringify(map);
  const nextScriptSrc = scriptSrc.replace(cspHash(importMap), `${cspHash(nextImportMap)} ${pagefindHash}`);

  for (const { path, html } of pages) {
    await writeFile(path, html.replace(CSP_META, "").replace(IMPORT_MAP, () => `<script type="importmap">${nextImportMap}</script>`));
  }
  await writeFile(join(dist, CSP_FILE), `${nextScriptSrc}\n`);
  return nextScriptSrc;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const manifest = JSON.parse(await readFile(process.env.MANIFEST_PATH ?? ".manifest.json", "utf8"));
  const scriptSrc = await writeCsp(new URL("../dist/", import.meta.url).pathname, manifest.wikis.map((/** @type {{ key: string }} */ w) => w.key));
  console.log(`csp: ${CSP_FILE} (${scriptSrc.split(" ").filter((s) => s.startsWith("'sha256-")).length} hashes)`);
}
